import proj4 from 'proj4';

import { epsgToProj4 } from './crs.js';

// ==============================|| FLIGHT SETUP - GRID CRS ||============================== //

/**
 * How the plot grid's coordinates get into the orthophoto's CRS, or why they
 * cannot. Pure: no React and no browser, so `node --test` can run it.
 *
 * The source is the .prj's EPSG code when proj4 can be given a definition for
 * it, and otherwise the .prj's WKT itself (proj4 reads OGC and ESRI WKT). A
 * zipped shapefile arrives in WGS84 (shpjs reprojects it). When the grid and
 * the ortho name the same EPSG code, the coordinates pass through unchanged.
 */

const WGS84 = '+proj=longlat +datum=WGS84 +no_defs';

export const GRID_CRS_ERRORS = {
  noPrj: 'The plot grid has no .prj file, so its coordinate system is unknown. Select the .prj together with the .shp, .shx and .dbf.',
  unreadable: (name) =>
    `The plot grid’s coordinate system (${name}) could not be read. Export the grid again with an EPSG code, for example in QGIS: Export > Save Features As > CRS.`,
  noOrthoCrs: 'The orthophoto has no coordinate system, so the plot grid cannot be placed on it.',
  unsupported: (name) => `The orthophoto’s coordinate system (${name}) is not supported for converting the plot grid.`,
  failed: 'The plot grid could not be converted to the orthophoto’s coordinate system.'
};

const code = (epsg) => (epsg == null || epsg === '' || !Number.isFinite(Number(epsg)) ? null : Number(epsg));

/**
 * { status: 'same' | 'converted' | 'blocked', from, to, convert, error }.
 * `convert(x, y)` is set only when converted; it returns [x, y] in the
 * ortho's CRS and throws when the result is not finite.
 */
export function gridConversion(ortho, shapefile) {
  const zipped = shapefile.coordinateSpace === 'wgs84';
  const from = shapefile.crs || 'unknown';
  const to = ortho.crs || 'unknown';
  const blocked = (error) => ({ status: 'blocked', from, to, convert: null, error });

  if (!zipped && !shapefile.wkt) return blocked(GRID_CRS_ERRORS.noPrj);

  // Both codes present and equal: nothing to convert, whatever proj4 knows.
  const sourceCode = zipped ? 4326 : code(shapefile.epsg);
  const targetCode = code(ortho.epsg);
  if (sourceCode != null && targetCode != null && sourceCode === targetCode) {
    return { status: 'same', from, to, convert: null, error: null };
  }

  if (targetCode == null) return blocked(GRID_CRS_ERRORS.noOrthoCrs);
  const target = epsgToProj4(targetCode);
  if (!target) return blocked(GRID_CRS_ERRORS.unsupported(to));

  const source = zipped ? WGS84 : (sourceCode != null && epsgToProj4(sourceCode)) || shapefile.wkt;
  let converter;
  try {
    converter = proj4(source, target);
  } catch {
    // proj4 throws plain strings as well as Errors: the thrown value is not used
    return blocked(GRID_CRS_ERRORS.unreadable(from));
  }

  const convert = (x, y) => {
    const point = converter.forward([x, y]);
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) throw new Error(GRID_CRS_ERRORS.failed);
    return [point[0], point[1]];
  };
  return { status: 'converted', from, to, convert, error: null };
}
