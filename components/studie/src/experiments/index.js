// Processors of real experiments: meta.json names one by "processor".
// A new real experiment with its own data processing adds a module here
// (docs/AUTHORING.md, «Опыт»); one that only collects a table can use "table".
'use strict';

const paperThickness = require('./paperThickness');
const pendulumG = require('./pendulumG');
const phyphoxSensors = require('./phyphoxSensors');
const beatsTwoSources = require('./beatsTwoSources');
const wavelengthAntenna = require('./wavelengthAntenna');
const sdrSpectrum = require('./sdrSpectrum');
const noiseFloor = require('./noiseFloor');
const gainAdc = require('./gainAdc');
const meteorPass = require('./meteorPass');
const dopplerPass = require('./dopplerPass');
const postAntennas = require('./postAntennas');
const trackingPlanFact = require('./trackingPlanFact');

// Generic: stores the filled table as is, without calculations.
const table = {
  id: 'table',
  validate(input, meta) {
    const cols = meta?.table?.columns || [];
    const rows = (Array.isArray(input?.rows) ? input.rows : []).slice(0, meta?.table?.max_rows || 20)
      .map(r => Object.fromEntries(cols.map(c => [c.id, String(r?.[c.id] ?? '').slice(0, 40)])));
    return { errors: rows.length ? [] : ['Заполните хотя бы одну строку.'], data: { rows } };
  },
  compute(data) { return { rows: data.rows, warnings: [] }; },
};

// Processors that declare `columns` (and `params`) are checked against
// meta.json of the experiment by the content validator; their result carries
// `report` (main lines, paragraphs, tables, conclusions) that the experiment
// page shows without code of its own (public/assets/experiment.js).
const PROCESSORS = Object.fromEntries([
  paperThickness, pendulumG, phyphoxSensors, beatsTwoSources, wavelengthAntenna,
  sdrSpectrum, noiseFloor, gainAdc, meteorPass, dopplerPass, postAntennas, trackingPlanFact, table,
].map(p => [p.id, p]));

module.exports = { PROCESSORS, get: (id) => PROCESSORS[id] || null };
