"""
A reviewer's brush strokes, laid onto the field's grid.

A stroke is what the Reviewer's brush drew: a path in the orthophoto's
coordinates (metres) and the brush's width. Two kinds:

  add    "this is canopy, and it is this plot's": the pixels become canopy and
         go to the plot the stroke was drawn on, whatever the watershed says
  erase  "this isn't canopy" (weeds, an alley, shadow): no plot gets it

Strokes are kept as paths, not pixels, so they don't depend on how closely the
Reviewer was zoomed in, and they lay onto whatever grid a run reads the field at.
A pixel is under a stroke when its centre is within half the brush's width of
the path, which is how the Reviewer previews it.

Strokes apply in the order they were drawn, plot by plot in the order the plots
were last corrected, so a later stroke wins where two overlap.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

MODES = ("add", "erase")


@dataclass(frozen=True)
class Stroke:
    mode: str  # add / erase
    width_m: float  # the brush's diameter
    points: tuple[tuple[float, float], ...]  # the path, in the field's CRS

    @classmethod
    def from_record(cls, record: dict) -> "Stroke":
        flat = record["points"]
        return cls(record["mode"], float(record["widthM"]), tuple(zip(flat[0::2], flat[1::2], strict=True)))

    def geometry(self):
        from shapely.geometry import LineString, Point

        path = Point(self.points[0]) if len(set(self.points)) == 1 else LineString(self.points)
        return path.buffer(self.width_m / 2, quad_segs=8)


@dataclass(frozen=True)
class PlotStrokes:
    plot_id: str
    strokes: tuple[Stroke, ...]


@dataclass
class Painted:
    """The strokes on the field's grid."""

    erase: np.ndarray  # HxW bool: not canopy
    claim: np.ndarray  # HxW uint16: the label of the plot this canopy was painted for; 0 = none

    def __bool__(self) -> bool:
        return bool(self.erase.any() or self.claim.any())


def lay_strokes(corrections: list[PlotStrokes], labels: dict[str, int], transform, shape: tuple[int, int]) -> Painted:
    """Rasterizes every plot's strokes onto the field's grid. `labels` maps plot
    id to the plot's label in this run; strokes of a plot that isn't reported
    (a blank box, or one off the orthophoto) still erase, but claim for nobody."""
    from affine import Affine
    from rasterio.features import rasterize
    from rasterio.transform import rowcol

    H, W = shape
    erase = np.zeros(shape, bool)
    claim = np.zeros(shape, np.uint16)
    for plot in corrections:
        label = labels.get(plot.plot_id, 0)
        for stroke in plot.strokes:
            geom = stroke.geometry()
            x0, y0, x1, y1 = geom.bounds
            rows, cols = rowcol(transform, [x0, x1], [y1, y0])  # top-left, bottom-right
            r0, r1 = max(0, min(rows)), min(H, max(rows) + 1)
            c0, c1 = max(0, min(cols)), min(W, max(cols) + 1)
            if r0 >= r1 or c0 >= c1:
                continue  # off the field
            window = transform @ Affine.translation(c0, r0)
            under = rasterize([(geom, 1)], out_shape=(r1 - r0, c1 - c0), transform=window, fill=0, dtype="uint8") > 0
            if not under.any():
                continue
            if stroke.mode == "add" and label:
                claim[r0:r1, c0:c1][under] = label
                erase[r0:r1, c0:c1][under] = False
            elif stroke.mode == "erase":
                erase[r0:r1, c0:c1][under] = True
                claim[r0:r1, c0:c1][under] = 0
    return Painted(erase=erase, claim=claim)
