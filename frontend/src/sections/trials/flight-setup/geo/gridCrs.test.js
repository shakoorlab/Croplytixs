import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GRID_CRS_ERRORS, gridConversion } from './gridCrs.js';

// A QGIS export: ESRI-style WKT with no EPSG tag.
const ESRI_WGS84 =
  'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const LAMBERT_93 = 'PROJCS["RGF93 v1 / Lambert-93",GEOGCS["RGF93 v1"],AUTHORITY["EPSG","2154"]]';

const utm20 = { epsg: 32620, crs: 'EPSG:32620' };
const loose = (epsg, wkt, crs) => ({ coordinateSpace: 'native', epsg, wkt, crs });

test('an ESRI WGS84 .prj converts to UTM 20N', () => {
  const conversion = gridConversion(utm20, loose(null, ESRI_WGS84, 'GCS_WGS_1984'));
  assert.equal(conversion.status, 'converted');
  const [x, y] = conversion.convert(-61.488, 16.402);
  // pyproj: EPSG:4326 → EPSG:32620
  assert.ok(Math.abs(x - 661459.706) < 0.01, `x = ${x}`);
  assert.ok(Math.abs(y - 1814004.887) < 0.01, `y = ${y}`);
});

test('the same EPSG code passes through, even one proj4 is not given', () => {
  const conversion = gridConversion({ epsg: 2154, crs: 'EPSG:2154' }, loose(2154, LAMBERT_93, 'EPSG:2154'));
  assert.equal(conversion.status, 'same');
  assert.equal(conversion.convert, null);
  assert.equal(conversion.error, null);
});

test('two missing codes are not the same', () => {
  const conversion = gridConversion({ epsg: null, crs: 'unknown' }, loose(null, ESRI_WGS84, 'GCS_WGS_1984'));
  assert.notEqual(conversion.status, 'same');
  assert.equal(conversion.error, GRID_CRS_ERRORS.noOrthoCrs);
});

test('an unreadable .prj is blocked, not thrown', () => {
  const conversion = gridConversion(utm20, loose(null, 'NOT_A_CRS["x"]', 'unknown'));
  assert.equal(conversion.status, 'blocked');
  assert.equal(conversion.error, GRID_CRS_ERRORS.unreadable('unknown'));
});

test('no .prj is blocked', () => {
  const conversion = gridConversion(utm20, loose(null, null, 'unknown'));
  assert.equal(conversion.status, 'blocked');
  assert.equal(conversion.error, GRID_CRS_ERRORS.noPrj);
});

test('an ortho with no code is blocked as having no coordinate system', () => {
  const conversion = gridConversion({ epsg: null, crs: 'unknown' }, loose(32620, 'PROJCS["x"]', 'EPSG:32620'));
  assert.equal(conversion.error, GRID_CRS_ERRORS.noOrthoCrs);
});

test('an ortho code proj4 is not given is blocked as not supported', () => {
  const conversion = gridConversion({ epsg: 2154, crs: 'EPSG:2154' }, loose(null, ESRI_WGS84, 'GCS_WGS_1984'));
  assert.equal(conversion.error, GRID_CRS_ERRORS.unsupported('EPSG:2154'));
});

test('a zipped grid is WGS84', () => {
  const zipped = { coordinateSpace: 'wgs84', epsg: 4326, crs: 'EPSG:4326' };
  const [x, y] = gridConversion(utm20, zipped).convert(-61.488, 16.402);
  assert.ok(Math.abs(x - 661459.706) < 0.01 && Math.abs(y - 1814004.887) < 0.01);
  assert.equal(gridConversion({ epsg: 4326, crs: 'EPSG:4326' }, zipped).status, 'same');
});
