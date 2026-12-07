import { openRaster, readWindow } from 'api/map';
import { ringBounds } from './fieldGeometry';

export { ringBounds };

// ==============================|| REVIEWER - PLOT PICTURE ||============================== //

/**
 * One plot's picture: the photo around its box from the viewing COG, and, for
 * every pixel of it, which plot the watershed gave that pixel's canopy to (from
 * the result's assignment raster, resampled onto the photo's pixels).
 *
 * The frame is the box plus a margin on every side, so the neighbours a plot
 * grows into, or loses canopy to, are in view.
 *
 * A reviewer's brush strokes (api/corrections.js) are laid over the labels
 * here the way the next run will lay them over the canopy: a pixel whose centre
 * is within half the brush's width of a stroke's path becomes the painted
 * plot's canopy (`add`) or no canopy (`erase`), later strokes winning.
 */

const MARGIN_SHARE = 0.35; // of the box's longer side
const MIN_MARGIN = 0.5; // map units (metres)
const MAX_SIDE = 1400; // photo pixels across the longer side; coarser levels past this

export const COLOURS = {
  plot: [255, 79, 216], // this plot's canopy: magenta stands out against green leaves
  neighbour: [79, 179, 255], // canopy another plot was given
  noPlot: [190, 190, 190], // canopy no plot reached
  box: '#ff3b30', // this plot's box, red as in the field picture
  otherBox: 'rgba(255, 255, 255, 0.55)',
  passed: '#4fc3f7', // a plot that passed with no flag and nobody reviewed, in the full view: light blue
  pending: '#ffd54a' // a flagged plot nobody has reviewed, in the full view: yellow, as warning orange reads too close to red
};

export function frameFor(ring) {
  const [minX, minY, maxX, maxY] = ringBounds(ring);
  const margin = Math.max(MIN_MARGIN, MARGIN_SHARE * Math.max(maxX - minX, maxY - minY));
  return [minX - margin, minY - margin, maxX + margin, maxY + margin];
}

const pictures = new Map();
const MAX_PICTURES = 12;

async function build(viewUrl, assignmentUrl, ring) {
  const frame = frameFor(ring);
  const [view, assignment] = await Promise.all([openRaster(viewUrl), openRaster(assignmentUrl)]);
  const photo = await readWindow(view, frame, { maxSide: MAX_SIDE, samples: [0, 1, 2], interleave: true });
  const owners = await readWindow(assignment, frame, { maxSide: 1e6, samples: [0] });
  const source = owners.data[0];

  // Nearest owner for each photo pixel: the two grids rarely share a pixel size
  // (the field is read at about the model's 2.3 cm) or an origin.
  const { width, height } = photo;
  const columns = new Int32Array(width);
  for (let i = 0; i < width; i += 1) {
    const x = photo.originX + (i + 0.5) * photo.resX;
    columns[i] = Math.floor((x - owners.originX) / owners.resX);
  }
  const labels = new Uint16Array(width * height);
  for (let j = 0; j < height; j += 1) {
    const y = photo.originY + (j + 0.5) * photo.resY;
    const row = Math.floor((y - owners.originY) / owners.resY);
    if (row < 0 || row >= owners.height) continue;
    const base = row * owners.width;
    for (let i = 0; i < width; i += 1) {
      const column = columns[i];
      if (column >= 0 && column < owners.width) labels[j * width + i] = source[base + column];
    }
  }

  return {
    width,
    height,
    rgb: photo.data,
    labels,
    cmPerPixel: Math.abs(photo.resX) * 100,
    // map coordinates → picture pixels, and back
    toPixel: ([x, y]) => [(x - photo.originX) / photo.resX, (y - photo.originY) / photo.resY],
    toMap: ([i, j]) => [photo.originX + i * photo.resX, photo.originY + j * photo.resY],
    frame
  };
}

/** The plot's picture, read once per link and plot and kept for a few plots, so stepping back is instant. */
export function loadPlotPicture(viewUrl, assignmentUrl, plot) {
  const key = `${viewUrl}|${assignmentUrl}|${plot.plotId}`;
  if (!pictures.has(key)) {
    const loading = build(viewUrl, assignmentUrl, plot.box);
    loading.catch(() => pictures.delete(key));
    pictures.set(key, loading);
    while (pictures.size > MAX_PICTURES) pictures.delete(pictures.keys().next().value);
  }
  return pictures.get(key);
}

/** The photo alone, as a canvas: what an erase stroke shows while it is drawn. */
export function photoCanvas(picture) {
  if (!picture.photoCanvas) {
    const canvas = document.createElement('canvas');
    canvas.width = picture.width;
    canvas.height = picture.height;
    const image = canvas.getContext('2d').createImageData(picture.width, picture.height);
    for (let i = 0, p = 0; i < picture.width * picture.height; i += 1, p += 4) {
      image.data[p] = picture.rgb[i * 3];
      image.data[p + 1] = picture.rgb[i * 3 + 1];
      image.data[p + 2] = picture.rgb[i * 3 + 2];
      image.data[p + 3] = 255;
    }
    canvas.getContext('2d').putImageData(image, 0, 0);
    picture.photoCanvas = canvas;
  }
  return picture.photoCanvas;
}

/** A stroke's path in picture pixels, and its radius. */
export function strokeInPicture(picture, stroke) {
  const path = [];
  for (let i = 0; i + 1 < stroke.points.length; i += 2) path.push(picture.toPixel([stroke.points[i], stroke.points[i + 1]]));
  return { path, radius: stroke.widthM / 2 / (picture.cmPerPixel / 100) };
}

/** Sets `value` on every pixel whose centre is within `radius` of the path. */
function fillPath(target, width, height, path, radius, value) {
  const r2 = radius * radius;
  const segments = path.length === 1 ? [[path[0], path[0]]] : path.slice(1).map((point, i) => [path[i], point]);
  segments.forEach(([[ax, ay], [bx, by]]) => {
    const i0 = Math.max(0, Math.floor(Math.min(ax, bx) - radius));
    const i1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + radius));
    const j0 = Math.max(0, Math.floor(Math.min(ay, by) - radius));
    const j1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + radius));
    const dx = bx - ax;
    const dy = by - ay;
    const length2 = dx * dx + dy * dy;
    for (let j = j0; j <= j1; j += 1) {
      const py = j + 0.5;
      for (let i = i0; i <= i1; i += 1) {
        const px = i + 0.5;
        const t = length2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2)) : 0;
        const ex = px - (ax + t * dx);
        const ey = py - (ay + t * dy);
        if (ex * ex + ey * ey <= r2) target[j * width + i] = value;
      }
    }
  });
}

/**
 * The picture's labels with the flight's strokes laid on: `corrections` is the
 * flight's [{ plotId, strokes, at }], `labelOf` maps a plot id to its label in
 * this result. Returns the picture's own labels when no stroke is in view.
 */
export function paintedLabels(picture, corrections, labelOf) {
  const { width, height } = picture;
  const [fx0, fy0, fx1, fy1] = picture.frame;
  let labels = picture.labels;
  const ordered = [...corrections].sort((a, b) => ((a.at || '') < (b.at || '') ? -1 : (a.at || '') > (b.at || '') ? 1 : 0));
  ordered.forEach((plot) => {
    const label = labelOf[plot.plotId];
    plot.strokes.forEach((stroke) => {
      if (stroke.mode === 'add' && !label) return;
      const half = stroke.widthM / 2;
      let inView = false;
      for (let i = 0; i + 1 < stroke.points.length && !inView; i += 2) {
        const x = stroke.points[i];
        const y = stroke.points[i + 1];
        inView = x >= fx0 - half && x <= fx1 + half && y >= fy0 - half && y <= fy1 + half;
      }
      if (!inView) return;
      if (labels === picture.labels) labels = new Uint16Array(picture.labels);
      const { path, radius } = strokeInPicture(picture, stroke);
      fillPath(labels, width, height, path, radius, stroke.mode === 'add' ? label : 0);
    });
  });
  return labels;
}

function blend(pixels, offset, colour, alpha) {
  pixels[offset] = pixels[offset] * (1 - alpha) + colour[0] * alpha;
  pixels[offset + 1] = pixels[offset + 1] * (1 - alpha) + colour[1] * alpha;
  pixels[offset + 2] = pixels[offset + 2] * (1 - alpha) + colour[2] * alpha;
}

/**
 * Draws the picture: the photo, and over it (unless `showMask` is off) this
 * plot's canopy with a solid edge, the canopy other plots were given, canopy no
 * plot reached, and the boxes. `opacity` scales the canopy tints; `labels` are
 * the picture's own unless strokes have been laid on (paintedLabels).
 */
export function drawPlotPicture(
  canvas,
  picture,
  { plot, plots = [], showMask = true, opacity = 0.6, noPlotValue = null, labels = picture.labels }
) {
  const { width, height, rgb } = picture;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const image = context.createImageData(width, height);
  const pixels = image.data;
  for (let i = 0, p = 0; i < width * height; i += 1, p += 4) {
    pixels[p] = rgb[i * 3];
    pixels[p + 1] = rgb[i * 3 + 1];
    pixels[p + 2] = rgb[i * 3 + 2];
    pixels[p + 3] = 255;
  }

  if (showMask) {
    const own = plot.label;
    const fill = 0.6 * opacity;
    const other = 0.45 * opacity;
    for (let j = 0; j < height; j += 1) {
      for (let i = 0; i < width; i += 1) {
        const k = j * width + i;
        const label = labels[k];
        if (!label) continue;
        if (label === own) {
          // Solid on the edge, so the outline reads at any opacity.
          const edge =
            i === 0 ||
            j === 0 ||
            i === width - 1 ||
            j === height - 1 ||
            labels[k - 1] !== own ||
            labels[k + 1] !== own ||
            labels[k - width] !== own ||
            labels[k + width] !== own;
          blend(pixels, k * 4, COLOURS.plot, edge ? Math.max(0.9, fill) : fill);
        } else if (noPlotValue != null && label === noPlotValue) {
          blend(pixels, k * 4, COLOURS.noPlot, other);
        } else {
          blend(pixels, k * 4, COLOURS.neighbour, other);
        }
      }
    }
  }
  context.putImageData(image, 0, 0);

  if (!showMask) return;
  const line = Math.max(1.5, Math.max(width, height) / 360);
  const [fx0, fy0, fx1, fy1] = picture.frame;
  const path = (ring) => {
    context.beginPath();
    ring.forEach((point, index) => {
      const [x, y] = picture.toPixel(point);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.closePath();
  };
  context.setLineDash([line * 3, line * 2]);
  context.lineWidth = line;
  context.strokeStyle = COLOURS.otherBox;
  plots.forEach((other) => {
    if (other.plotId === plot.plotId || !other.box) return;
    const [x0, y0, x1, y1] = ringBounds(other.box);
    if (x1 < fx0 || x0 > fx1 || y1 < fy0 || y0 > fy1) return;
    path(other.box);
    context.stroke();
  });
  context.setLineDash([]);
  context.lineWidth = line * 1.4;
  context.strokeStyle = COLOURS.box;
  path(plot.box);
  context.stroke();
}
