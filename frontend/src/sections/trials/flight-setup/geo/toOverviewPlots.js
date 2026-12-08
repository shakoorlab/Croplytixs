import { applyAffine, invertAffine } from './crs';
import { GRID_CRS_ERRORS, gridConversion } from './gridCrs';

/**
 * Projects shapefile polygons into the ortho's overview pixel space.
 *
 * map coords → (inverse geotransform) → full-resolution pixels → (overview
 * scale) → overview pixels. Doing it in that order keeps the georeferencing
 * exact and confines the preview's downsampling to a single multiply, so the
 * grid lands where the imagery actually is rather than approximately near it.
 *
 * A grid in another CRS is first converted into the ortho's (gridConversion).
 * `conversion` says how, or why it cannot be; a blocked one places no plots.
 */
export function toOverviewPlots(ortho, shapefile, mapping = {}) {
  if (!ortho || !shapefile) return { plots: [], error: null, conversion: null };
  const conversion = gridConversion(ortho, shapefile);
  if (!ortho.affine || !shapefile.features?.length || conversion.status === 'blocked') return { plots: [], error: null, conversion };

  const inverse = invertAffine(ortho.affine);
  if (!inverse) return { plots: [], error: 'The orthophoto’s transform is not invertible, so plots cannot be placed on it.', conversion };

  // Into the ortho's CRS first, when the grid is in another one. A vertex that
  // will not convert blocks the whole grid, below.
  let failed = false;
  const toOrthoCrs =
    conversion.convert &&
    ((x, y) => {
      try {
        return conversion.convert(x, y);
      } catch {
        failed = true;
        return [NaN, NaN];
      }
    });

  const scaleX = ortho.overviewWidth / ortho.width;
  const scaleY = ortho.overviewHeight / ortho.height;

  const plots = shapefile.features
    .map((feature, index) => {
      const source = feature.rings[0];
      if (!source || source.length < 3) return null;

      // shapefiles repeat the first vertex to close the ring; drop it for drawing
      const closed = source.length > 3 && source[0][0] === source[source.length - 1][0] && source[0][1] === source[source.length - 1][1];
      const vertices = closed ? source.slice(0, -1) : source;

      // in the ortho's CRS: kept for rows and columns from positions (gridPositions.js)
      const mapRing = vertices.map(([mx, my]) => (toOrthoCrs ? toOrthoCrs(mx, my) : [mx, my]));
      const ring = mapRing.map(([x, y]) => {
        const [col, row] = applyAffine(inverse, x, y);
        return [col * scaleX, row * scaleY];
      });

      const props = feature.properties || {};
      const value = (key) => (key && props[key] != null ? String(props[key]).trim() : '');

      const gridId =
        mapping.identity === 'grid' && (mapping.row || mapping.col)
          ? [value(mapping.row), value(mapping.col)].filter(Boolean).join('-')
          : '';

      return {
        plotId: gridId || value(mapping.plot_id) || String(index + 1).padStart(3, '0'),
        genotype: value(mapping.genotype),
        rep: value(mapping.rep),
        row: value(mapping.row),
        col: value(mapping.col),
        featureIndex: index,
        mapRing,
        ring
      };
    })
    .filter(Boolean);

  if (failed)
    return { plots: [], error: null, conversion: { ...conversion, status: 'blocked', convert: null, error: GRID_CRS_ERRORS.failed } };
  return { plots, error: null, conversion };
}

/**
 * How much of the grid actually falls on the image. A shapefile from the wrong
 * field or the wrong CRS parses perfectly and then lands nowhere near the
 * raster, which is worth catching before anyone clips 144 empty tiles.
 */
export function gridCoverage(plots, ortho) {
  if (!plots.length || !ortho) return 1;
  const inside = plots.filter((plot) => {
    const [cx, cy] = plot.ring.reduce(([sx, sy], [x, y]) => [sx + x, sy + y], [0, 0]).map((v) => v / plot.ring.length);
    return cx >= 0 && cy >= 0 && cx <= ortho.overviewWidth && cy <= ortho.overviewHeight;
  });
  return inside.length / plots.length;
}
