"""
Fine-tuning: the lab's training script (plot-indice-extraction,
Modeling/Train/2_train_unet_5fold.py) ported, with the same letterbox to
128 px, the same augmentations, ImageNet normalisation, and the same masked
BCE + Dice loss.

What is different, and why:
  - It starts from the parent model's weights (the current Global), not from
    ImageNet's, with a lower learning rate and fewer epochs (app/settings.py).
  - One model, on the pool's train plots. There is no cross-validation: the
    per-site check (score.py) tests the candidate on plots it never saw.
  - Each plot's pixels in the loss are weighted by alpha times the plot's
    weight. With every weight 1 the loss is the lab's, exactly.
  - Accepted plots are sampled again each epoch (pool.epoch_sample).
  - CPU only, on every core, so a run gives the same result on a laptop and
    on Cloud Run as far as PyTorch allows.

PyTorch, segmentation_models_pytorch and albumentations are imported inside
the functions: the API imports this package without them.
"""

from __future__ import annotations

import logging
import os
import random
from pathlib import Path
from typing import Any, Callable

import numpy as np

from .pool import PoolPlot, epoch_sample

log = logging.getLogger("croplytix.training")

IMG_SIZE = 128  # model input: clips letterboxed to this square
IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)


class TrainingError(Exception):
    """A problem with the run or its inputs, said so the Model manager can act on it."""


# ---------------------------------------------------------------------------
# chips
# ---------------------------------------------------------------------------
def load_chip(image_path: Path, mask_path: Path) -> tuple[np.ndarray, np.ndarray]:
    """(RGBA HxWx4 uint8, mask HxW uint8), read with PIL as the lab's script does."""
    from PIL import Image

    with Image.open(image_path) as im:
        rgba = np.array(im)
    with Image.open(mask_path) as im:
        mask = np.array(im)
    if rgba.ndim != 3 or rgba.shape[2] not in (3, 4):
        raise TrainingError(f"The image {image_path.name} is not RGB or RGBA.")
    if rgba.shape[2] == 3:
        rgba = np.concatenate([rgba, np.full(rgba.shape[:2] + (1,), 255, np.uint8)], axis=2)
    if mask.ndim == 3:
        mask = mask[:, :, 0]
    if mask.shape != rgba.shape[:2]:
        raise TrainingError(f"The mask of {image_path.stem} is not the same size as its image.")
    return rgba, mask


def letterbox(arr: np.ndarray, interp: int, size: int = IMG_SIZE) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    """The lab's letterbox. Resize so the longest side is `size`, with the
    aspect ratio kept, then centre the result on a zero square. Works for RGB
    and for 2-D masks. Returns the square and (top, left, new_h, new_w), so
    the caller can undo the padding."""
    from PIL import Image

    h, w = arr.shape[:2]
    scale = size / max(h, w)
    new_w, new_h = max(1, round(w * scale)), max(1, round(h * scale))
    resized = np.array(Image.fromarray(arr).resize((new_w, new_h), interp))
    top = (size - new_h) // 2
    left = (size - new_w) // 2
    if resized.ndim == 3:
        canvas = np.zeros((size, size, resized.shape[2]), dtype=arr.dtype)
    else:
        canvas = np.zeros((size, size), dtype=arr.dtype)
    canvas[top : top + new_h, left : left + new_w] = resized
    return canvas, (top, left, new_h, new_w)


def normalize(rgb: np.ndarray) -> np.ndarray:
    """ImageNet normalisation of uint8 RGB, as app/pipeline/detect.py does it for processing."""
    return ((rgb.astype(np.float32) / 255.0 - np.array(IMAGENET_MEAN, np.float32)) / np.array(IMAGENET_STD, np.float32)).astype(np.float32)


def augmentations(seed: int):
    """The lab's training transforms: geometric changes and a mild change of
    brightness and contrast, then ImageNet normalisation. Colour is the canopy
    signal, so no strong colour shift. albumentations 2 keeps its own random
    state, so the seed goes to Compose."""
    import albumentations as A

    return A.Compose(
        [
            A.HorizontalFlip(p=0.5),
            A.VerticalFlip(p=0.5),
            A.RandomRotate90(p=0.5),
            A.RandomBrightnessContrast(brightness_limit=0.15, contrast_limit=0.15, p=0.5),
            A.Normalize(mean=IMAGENET_MEAN, std=IMAGENET_STD, max_pixel_value=255.0),
        ],
        seed=seed,
    )


def prepare(rgba: np.ndarray, mask: np.ndarray, transform) -> tuple[Any, Any, Any]:
    """One training sample as the lab's CanopyDataset makes it: letterboxed,
    augmented and normalised RGB (CHW), the canopy mask and the alpha (1HW)."""
    import torch
    from PIL import Image

    rgb = rgba[:, :, :3]
    alpha = (rgba[:, :, 3] > 0).astype(np.uint8)
    canopy = (mask > 128).astype(np.uint8)
    # bilinear for the image, nearest for the masks, so they stay binary
    rgb_lb, _ = letterbox(rgb, Image.BILINEAR)
    canopy_lb, _ = letterbox(canopy, Image.NEAREST)
    alpha_lb, _ = letterbox(alpha, Image.NEAREST)
    out = transform(image=rgb_lb, masks=[canopy_lb, alpha_lb])
    canopy_r, alpha_r = out["masks"]
    img = torch.from_numpy(np.ascontiguousarray(out["image"])).permute(2, 0, 1)
    return img, torch.from_numpy(np.ascontiguousarray(canopy_r)).float().unsqueeze(0), torch.from_numpy(np.ascontiguousarray(alpha_r)).float().unsqueeze(0)


# ---------------------------------------------------------------------------
# loss
# ---------------------------------------------------------------------------
def weighted_loss(logits, target, alpha, weights):
    """The lab's masked BCE + Dice over the whole batch, with each pixel
    weighted by alpha times its plot's weight. Padding and pixels outside the
    plot have alpha 0, so they never count. A plot of weight 2 counts as if it
    were in the batch twice; with every weight 1 this is the lab's loss."""
    import torch
    import torch.nn.functional as F

    w = alpha * weights.view(-1, 1, 1, 1)
    bce = (F.binary_cross_entropy_with_logits(logits, target, reduction="none") * w).sum() / (w.sum() + 1e-6)
    prob = torch.sigmoid(logits)
    inter = (w * prob * target).sum()
    dice = 1 - (2 * inter + 1e-6) / ((w * prob).sum() + (w * target).sum() + 1e-6)
    return bce + dice


# ---------------------------------------------------------------------------
# the model
# ---------------------------------------------------------------------------
def use_every_core() -> None:
    import torch

    torch.set_num_threads(os.cpu_count() or 1)


def seed_everything(seed: int) -> None:
    import torch

    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)


def fine_tune(
    model,
    train: list[PoolPlot],
    chips: dict[str, tuple[np.ndarray, np.ndarray]],
    *,
    epochs: int,
    lr: float,
    batch: int,
    accepted_max_share: float,
    seed: int,
    on_epoch: Callable[[int, int, float], None] | None = None,
) -> list[float]:
    """Trains `model` in place on the train plots for exactly `epochs` epochs
    (no early stopping) with Adam. Returns the mean loss of each epoch."""
    import torch

    seed_everything(seed)
    rng = np.random.default_rng(seed)  # the accepted sample and the batch order
    transform = augmentations(seed)
    optimiser = torch.optim.Adam(model.parameters(), lr=lr)
    model.train()
    losses: list[float] = []
    for epoch in range(1, epochs + 1):
        plots = epoch_sample(train, accepted_max_share, rng)
        order = rng.permutation(len(plots))
        total, steps = 0.0, 0
        for start in range(0, len(order), batch):
            items = [plots[i] for i in order[start : start + batch]]
            imgs, canopies, alphas = zip(*(prepare(*chips[p.name], transform) for p in items))
            weights = torch.tensor([p.weight for p in items], dtype=torch.float32)
            optimiser.zero_grad()
            loss = weighted_loss(model(torch.stack(imgs)), torch.stack(canopies), torch.stack(alphas), weights)
            loss.backward()
            optimiser.step()
            total += loss.item()
            steps += 1
        losses.append(total / max(steps, 1))
        log.info("training: epoch %d/%d, %d plots, loss %.4f", epoch, epochs, len(plots), losses[-1])
        if on_epoch:
            on_epoch(epoch, epochs, losses[-1])
    return losses


def save_state_dict(model, path: Path) -> None:
    """The candidate as a state_dict, the form detect.load_model reads."""
    import torch

    torch.save(model.state_dict(), path)
