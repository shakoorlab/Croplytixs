import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildTraitSeries, dayOf, firstFlightDate, traitsToCsv } from './traits.js';

/** A processed flight whose plots are one per genotype, with the cover given. */
function flight(id, flightDate, day, covers) {
  return {
    id,
    flightDate,
    day,
    status: 'complete',
    model: 'Base v1',
    results: { plots: Object.entries(covers).map(([genotype, cover]) => ({ plotId: genotype, genotype, cover, qc: 'accepted' })) }
  };
}

/** Three flights ten days apart. Genotype A crosses 50 % between days 10 and 20; B is past it on the first flight. */
function trial(shift = 0) {
  return [
    flight('f1', '2026-07-01', 0 + shift, { A: 20, B: 55 }),
    flight('f2', '2026-07-11', 10 + shift, { A: 40, B: 70 }),
    flight('f3', '2026-07-21', 20 + shift, { A: 60, B: 80 })
  ];
}

test("days count from the trial's first flight", () => {
  const flights = [{ flightDate: '2026-08-20' }, { flightDate: null }, { flightDate: '2026-07-01' }, {}];
  assert.equal(firstFlightDate(flights), '2026-07-01');
  assert.equal(firstFlightDate([{}]), null);
  assert.equal(firstFlightDate(), null);
  assert.equal(dayOf('2026-07-01', '2026-07-01'), 0, 'the first flight is day 0');
  assert.equal(dayOf('2026-08-20', '2026-07-01'), 50);
  assert.equal(dayOf('2026-11-02', '2026-10-25'), 8, 'whole days, whatever the clock change');
  assert.equal(dayOf(null, '2026-07-01'), null);
  assert.equal(dayOf('2026-07-01', null), null);
});

test('days to 50 % on a known series', () => {
  const { dates, genotypes, defaultDay } = buildTraitSeries(trial());
  assert.deepEqual(
    dates.map((date) => date.day),
    [0, 10, 20]
  );
  assert.equal(defaultDay, 10);
  const a = genotypes.find((row) => row.genotype === 'A');
  assert.equal(a.traits.daysTo50, 15, '40 % on day 10, 60 % on day 20: 50 % on day 15');
  assert.equal(a.traits.daysTo50Censored, false);
  assert.equal(a.traits.maxRateWindow, 'day 0–10');
  const b = genotypes.find((row) => row.genotype === 'B');
  assert.equal(b.traits.daysTo50, 0);
  assert.equal(b.traits.daysTo50Censored, true, 'already past 50 % on the first flight');
});

test('cover AUC, max growth rate and final cover do not depend on where day 0 is', () => {
  const now = buildTraitSeries(trial());
  const before = buildTraitSeries(trial(21)); // the old count started 21 days before the first flight
  ['A', 'B'].forEach((genotype) => {
    const a = now.genotypes.find((row) => row.genotype === genotype).traits;
    const b = before.genotypes.find((row) => row.genotype === genotype).traits;
    assert.equal(a.auc, b.auc, genotype);
    assert.equal(a.maxRate, b.maxRate, genotype);
    assert.equal(a.finalCover, b.finalCover, genotype);
  });
  assert.equal(
    now.genotypes.find((row) => row.genotype === 'A').traits.daysTo50 + 21,
    before.genotypes.find((row) => row.genotype === 'A').traits.daysTo50
  );
});

test('the CSV names the first flight and counts days from it', () => {
  const series = buildTraitSeries(trial(), { coverAtDay: 5 });
  const lines = traitsToCsv(series, { trialName: 'Godet yam', firstFlightDate: '2026-07-01' }).trim().split('\n');
  assert.equal(
    lines[0],
    'trial,genotype,plots,flight_date,first_flight_date,days_since_first_flight,model_version,fractional_cover_pct,' +
      'days_from_first_flight_to_50_cover,days_to_50_is_upper_bound,cover_auc_cover_days,max_growth_rate_pct_per_day,' +
      'cover_at_day,cover_at_day_value,final_cover_pct,final_cover_day'
  );
  assert.ok(lines.includes('Godet yam,A,1,2026-07-11,2026-07-01,10,Base v1,40,15,false,800,2,5,30,60,20'), lines.join('\n'));
  assert.equal(lines.length, 1 + 2 * 3, 'a header, then one row per genotype and date');
});
