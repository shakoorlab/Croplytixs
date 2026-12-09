import { autoReps, gridPositions, repeatedIds, repeatedIdsMessage } from './geo/gridPositions.js';

// ==============================|| FLIGHT SETUP - PLOT IDENTITY ||============================== //

/**
 * Which polygon is which plot, before upload. Pure: no React and no browser,
 * so `node --test` can run it. The backend applies the same rules
 * (backend/app/pipeline/grid.py) to what `uploadMapping` sends.
 *
 * Three identities:
 *  - 'single': one plot ID field.
 *  - 'grid': a row field and a column field; the plot ID is "row-col".
 *  - 'position': rows and columns from where the boxes sit (gridPositions.js);
 *    the plot ID is "row-col".
 */

export const EMPTY_MAPPING = { identity: 'single', plot_id: '', row: '', col: '', genotype: '', rep: '', origin: 'top-left' };

/**
 * .dbf column names are whatever the exporter felt like: PLOT_NO, Plot, plot_id,
 * id_parcelle. Guessing from the real field list saves the common case; the user
 * still confirms or corrects it in the mapping card.
 */
export const FIELD_HINTS = {
  plot_id: [/^plot[_ ]?(no|id|num)?$/i, /parcelle/i, /^id$/i, /plot/i],
  row: [/^row$/i, /^ligne$/i, /^rang$/i],
  col: [/^col(umn)?$/i, /^range$/i, /^colonne$/i],
  genotype: [/^geno(type)?$/i, /^var(iety)?$/i, /accession/i, /entry/i, /cultivar/i],
  rep: [/^rep(licate)?$/i, /^block$/i, /^bloc$/i]
};

const fieldValue = (feature, field) => {
  const value = feature?.properties?.[field];
  return value == null ? '' : String(value).trim();
};

/**
 * The mapping guessed from the field names and the polygons' values.
 * With no row and column fields, and a plot ID field that repeats (or none),
 * plots are identified from their positions. A repeating ID field is then a
 * genotype (a hand-drawn grid labelled with the genotype, one box per rep).
 */
export function guessMapping(fields = [], features = []) {
  const pick = (patterns) => patterns.map((re) => fields.find((f) => re.test(f))).find(Boolean) || '';
  const plotId = pick(FIELD_HINTS.plot_id);
  const row = pick(FIELD_HINTS.row);
  const col = pick(FIELD_HINTS.col);
  const genotype = pick(FIELD_HINTS.genotype);
  const mapping = { ...EMPTY_MAPPING, plot_id: plotId, row, col, genotype, rep: pick(FIELD_HINTS.rep) };

  if (!(row && col)) {
    const idRepeats = Boolean(plotId && repeatedIds(features.map((feature) => fieldValue(feature, plotId))));
    if (!plotId || idRepeats) return { ...mapping, identity: 'position', plot_id: '', genotype: idRepeats ? plotId : genotype };
  }
  // no single id column but a row/column pair present → identify by row and column
  return { ...mapping, identity: !plotId && row && col ? 'grid' : 'single' };
}

/**
 * Each plot's identity, from the plots toOverviewPlots made.
 *
 * Returns { plots, grid, identified, repeated, positions, reps, repSource }:
 *  - plots: the same plots with plotId, rep and (identity 'position') row and
 *    col set, for the overview.
 *  - grid: gridPositions' result in identity 'position', else null.
 *  - identified: the mapping identifies the plots (the fields are mapped, or
 *    the positions were worked out).
 *  - repeated: the message for repeated plot IDs, or null.
 *  - positions, reps: one entry per polygon in file order (`featureCount`),
 *    null where there is none, or null when not used.
 *  - repSource: 'field' (a rep field is mapped), 'auto' (automatic reps), or null.
 */
export function identifyPlots(plots, { mapping, epsg, featureCount }) {
  const identity = mapping.identity;
  let grid = null;
  let cells = plots.map((plot) => (identity === 'grid' && mapping.row && mapping.col ? { row: plot.row, col: plot.col } : null));
  if (identity === 'position') {
    const rings = Array.from({ length: featureCount }, () => null);
    plots.forEach((plot) => (rings[plot.featureIndex] = plot.mapRing));
    grid = gridPositions(rings, { epsg, origin: mapping.origin || 'top-left' });
    cells = plots.map((plot) => grid.positions[plot.featureIndex]);
  }

  // Automatic reps: each genotype's copies in field order. They need rows and
  // columns and a genotype; a mapped rep field always wins.
  const repSource = mapping.rep ? 'field' : identity !== 'single' && mapping.genotype ? 'auto' : null;
  const plotReps = repSource === 'auto' ? autoReps(plots.map((plot, n) => cells[n] && { genotype: plot.genotype, ...cells[n] })) : null;

  const identified =
    identity === 'position' ? grid.ok : identity === 'grid' ? Boolean(mapping.row && mapping.col) : Boolean(mapping.plot_id);
  const named = plots.map((plot, n) => ({
    ...plot,
    ...(identity === 'position' && cells[n] ? { plotId: `${cells[n].row}-${cells[n].col}`, row: cells[n].row, col: cells[n].col } : {}),
    ...(plotReps ? { rep: plotReps[n] == null ? '' : String(plotReps[n]) } : {})
  }));
  const repeated = identified ? repeatedIds(named.map((plot) => plot.plotId)) : null;

  let reps = null;
  if (plotReps) {
    reps = Array.from({ length: featureCount }, () => null);
    plots.forEach((plot, n) => (reps[plot.featureIndex] = plotReps[n]));
  }

  return {
    plots: named,
    grid,
    identified,
    repeated: repeated ? repeatedIdsMessage(repeated) : null,
    positions: grid?.ok ? grid.positions : null,
    reps,
    repSource
  };
}

/** The mapping the upload sends: the fields as mapped, plus what identifyPlots worked out. */
export function uploadMapping(mapping, { positions, reps, repSource }) {
  const { origin, ...fields } = mapping;
  const body = mapping.identity === 'position' ? { ...fields, plot_id: '', row: '', col: '', origin, positions } : fields;
  if (repSource) body.repSource = repSource;
  if (repSource === 'auto') body.reps = reps;
  return body;
}
