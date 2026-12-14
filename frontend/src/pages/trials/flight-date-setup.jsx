import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { mutate } from 'swr';

// material-ui
import Box from '@mui/material/Box';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Chip from '@mui/material/Chip';
import Button from '@mui/material/Button';
import Alert from '@mui/material/Alert';

// project imports
import MainCard from 'components/MainCard';
import PageHeader from 'components/PageHeader';
import TrialTabs from 'sections/trials/TrialTabs';
import { NESTED_PANEL } from 'sections/trials/surfaces';
import { putRoster, trialKey, trialsKey, useRoster, useTrial } from 'api/trials';
import { startFlightUpload } from 'api/uploads';
import FileDropCard from 'sections/trials/flight-setup/FileDropCard';
import OrthoOverview from 'sections/trials/flight-setup/OrthoOverview';
import ShapefileMapping from 'sections/trials/flight-setup/ShapefileMapping';
import FlightDetailsPanel from 'sections/trials/flight-setup/FlightDetailsPanel';
import { formatBytes, inspectShapefileSelection, readFieldMapFile, rosterBody } from 'sections/trials/flight-setup/utils';
import { ALTITUDES } from 'sections/trials/flight-setup/constants';
import { readOrtho, releaseOrtho } from 'sections/trials/flight-setup/geo/readOrtho';
import { readShapefile } from 'sections/trials/flight-setup/geo/readShapefile';
import { gridCoverage, toOverviewPlots } from 'sections/trials/flight-setup/geo/toOverviewPlots';
import { EMPTY_MAPPING, guessMapping, identifyPlots, uploadMapping } from 'sections/trials/flight-setup/plotIdentity';
import { compareFieldMap } from 'sections/trials/flight-setup/fieldMap';
import { useModelOptions } from 'api/modelOptions';

// assets
import PictureOutlined from '@ant-design/icons/PictureOutlined';
import FileZipOutlined from '@ant-design/icons/FileZipOutlined';
import BorderOuterOutlined from '@ant-design/icons/BorderOuterOutlined';

// ==============================|| TRIALS - FLIGHT DATE SETUP ||============================== //

export default function FlightDateSetup() {
  const { trialId } = useParams();
  const navigate = useNavigate();
  const { data: trial } = useTrial(trialId);
  // The trial's field map, if it has one: each upload's plots are checked against it.
  const { data: storedRoster, error: rosterLoadError, mutate: mutateRoster } = useRoster(trialId);
  const [fieldMapBusy, setFieldMapBusy] = useState(false);
  const [fieldMapError, setFieldMapError] = useState(null);

  // --- staged inputs · nothing is staged on arrival -------------------------
  const [ortho, setOrtho] = useState(null);
  const [orthoError, setOrthoError] = useState(null);
  const [orthoBusy, setOrthoBusy] = useState(false);
  const [shapefile, setShapefile] = useState(null);
  const [shapefileError, setShapefileError] = useState(null);
  const [shapefileBusy, setShapefileBusy] = useState(false);

  // --- grid alignment ------------------------------------------------------
  const [offset, setOffset] = useState({ dxCm: 0, dyCm: 0, rotDeg: 0 });
  const [insetCm, setInsetCm] = useState(10);
  const [mapping, setMapping] = useState(EMPTY_MAPPING);

  // --- flight details + upload ----------------------------------------------
  // Only facts about the flight. The model and area denominator are chosen when
  // the flight is run, not when its files arrive.
  const [config, setConfig] = useState({
    flightDate: '',
    capture: '12-ms'
  });
  // Only while the API records the flight and opens its upload sessions — a
  // moment. The bytes then go in the background, and this page hands over to
  // the Flights table, where the upload's progress shows.
  const [running, setRunning] = useState(false);
  const [submitError, setSubmitError] = useState(null);

  // The model processing starts with after ingest. The default until the user picks another.
  const { models, defaultModel, error: modelsError } = useModelOptions();
  const [modelId, setModelId] = useState(null);
  const model = models.find((option) => option.id === modelId) || defaultModel;

  const hasGrid = Boolean(ortho && shapefile);

  // real polygons, projected through the ortho's transform into overview pixels
  const {
    plots,
    error: projectionError,
    conversion
  } = useMemo(
    () => (hasGrid ? toOverviewPlots(ortho, shapefile, mapping) : { plots: [], error: null, conversion: null }),
    [hasGrid, ortho, shapefile, mapping]
  );

  // Which plot each polygon is: plot IDs, rows and columns from positions, automatic reps.
  const identities = useMemo(
    () => identifyPlots(plots, { mapping, epsg: ortho?.epsg, featureCount: shapefile?.featureCount || 0 }),
    [plots, mapping, ortho, shapefile]
  );
  // The plots to check, as indices into the overview's plots, and the mapping card's request to show them.
  const ambiguous = useMemo(() => {
    const flagged = new Set(identities.grid?.ambiguous || []);
    return identities.plots.flatMap((plot, index) => (flagged.has(plot.featureIndex) ? [index] : []));
  }, [identities]);
  const [ambiguousRequest, setAmbiguousRequest] = useState(0);

  const coverage = useMemo(() => (plots.length ? gridCoverage(plots, ortho) : 1), [plots, ortho]);
  const plotCount = plots.length || shapefile?.featureCount || 0;

  // the overview render is an object URL; let it go when the page does
  useEffect(() => () => releaseOrtho(ortho), [ortho]);

  // Both must describe the same ground. A grid in another CRS is converted into
  // the ortho's; one that cannot be converted is a hard stop.
  const crsBlocked = hasGrid && conversion?.status === 'blocked';

  // The shapefile is optional: without one the flight is stored with no plot
  // grid. With one, it has to fit the ortho before anything is sent.
  const blockers = useMemo(() => {
    const list = [];
    if (!ortho) list.push('No orthophoto staged.');
    if (orthoError) list.push('Orthophoto could not be read.');
    if (shapefileError) list.push('Shapefile could not be read.');
    if (projectionError) list.push('Plot polygons could not be placed on the ortho.');
    if (conversion?.status === 'blocked') list.push(conversion.error);
    if (hasGrid && conversion?.status !== 'blocked' && !projectionError && coverage < 0.5)
      list.push('Most plots fall outside the orthophoto — wrong shapefile, or wrong flight?');
    if (shapefile && mapping.identity === 'grid' && !(mapping.row && mapping.col)) list.push('Row and column fields are not both mapped.');
    if (shapefile && mapping.identity === 'single' && !mapping.plot_id) list.push('Plot ID field is not mapped.');
    if (hasGrid && identities.plots.length && mapping.identity === 'position' && !identities.grid.ok) list.push(identities.grid.error);
    if (identities.repeated) list.push(identities.repeated);
    if (!config.flightDate) list.push('Flight date is not set.');
    return list;
  }, [
    ortho,
    orthoError,
    shapefile,
    shapefileError,
    projectionError,
    hasGrid,
    conversion,
    coverage,
    mapping,
    identities,
    config.flightDate
  ]);

  // What the Upload button is about to send, shown under it.
  const uploadSummary = useMemo(() => {
    const files = [ortho?.file, ...(shapefile?.files || [])].filter(Boolean);
    if (!files.length) return null;
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    return `${formatBytes(bytes)} · ${files.length} file${files.length === 1 ? '' : 's'}${plotCount ? ` · ${plotCount} plots` : ' · no plot grid'}`;
  }, [ortho, shapefile, plotCount]);

  // ---- real decode --------------------------------------------------------
  // Everything the panel shows about the ortho — band count, CRS, GSD, the
  // preview itself — comes out of the file rather than being declared, so a
  // mislabelled upload is visible immediately.
  const handleOrthoSelect = async (fileList) => {
    const file = fileList[0];
    setOrthoError(null);
    setOrthoBusy(true);
    try {
      const next = await readOrtho(file, { combo: 'natural' });
      next.file = file;
      if (!next.georeferenced) {
        setOrthoError('This TIFF carries no georeferencing, so plots cannot be placed on it. Export it as a GeoTIFF.');
      }
      setOrtho((previous) => {
        releaseOrtho(previous);
        return next;
      });
      setConfig((current) => ({ ...current, flightDate: current.flightDate }));
    } catch (error) {
      setOrthoError(`Could not read that orthophoto — ${error.message}`);
      setOrtho(null);
    } finally {
      setOrthoBusy(false);
    }
  };

  // Re-decoding is the only way to change band combination; the preview is a
  // flattened 8-bit render, so the source bands are no longer available in it.
  const handleComboChange = async (combo) => {
    if (!ortho?.file) return;
    setOrthoBusy(true);
    try {
      const next = await readOrtho(ortho.file, { combo });
      setOrtho((previous) => {
        releaseOrtho(previous);
        return { ...next, file: ortho.file };
      });
    } catch (error) {
      setOrthoError(`Could not re-render that band combination — ${error.message}`);
    } finally {
      setOrthoBusy(false);
    }
  };

  const handleShapefileSelect = async (fileList) => {
    // Copy the files out *now*. A FileList is live: the drop card clears its
    // input as soon as it has handed the list over, which empties this same
    // object, so anything read from it after an `await` comes back empty — and
    // the upload then went out with no shapefile parts at all.
    const files = Array.from(fileList);
    const inspection = inspectShapefileSelection(files);
    setShapefileError(inspection.error);
    if (!inspection.ok) {
      setShapefile(null);
      setMapping(EMPTY_MAPPING);
      return;
    }

    setShapefileBusy(true);
    try {
      const next = await readShapefile(files);
      next.files = files; // the parsed view is for the screen; the bytes still go to the API
      setShapefile(next);
      // pre-select the mapping from the real attribute names
      setMapping(guessMapping(next.fields, next.features));
      if (!next.featureCount) setShapefileError('That shapefile contains no polygons.');
    } catch (error) {
      setShapefileError(`Could not read that shapefile — ${error.message}`);
      setShapefile(null);
      setMapping(EMPTY_MAPPING);
    } finally {
      setShapefileBusy(false);
    }
  };

  /**
   * With only a roster *count* on the trial (the plot map CSV is optional), this
   * is the honest comparison available: how many polygons carry a usable plot id,
   * versus how many plots the trial says it has. Once a roster is stored the
   * missing/unknown split becomes a real set difference.
   */
  const roster = useMemo(() => {
    if (!shapefile) return { matched: 0, missing: 0, unknown: 0, total: 0 };
    const total = trial?.plots || 0;
    const ids = new Set(identities.plots.map((plot) => plot.plotId).filter(Boolean));
    const identified = identities.identified ? ids.size : 0;
    return {
      matched: total ? Math.min(identified, total) : identified,
      missing: total ? Math.max(total - identified, 0) : 0,
      unknown: total ? Math.max(identified - total, 0) : 0,
      total: total || identified
    };
  }, [shapefile, identities, trial]);

  /**
   * With a field map, the real check: plot by plot, joined on row and column or
   * on plot ID. It only informs: the blockers and the upload do not read it.
   */
  const fieldCheck = useMemo(() => {
    if (!storedRoster || !identities.plots.length) return null;
    return compareFieldMap(identities.plots, storedRoster, {
      plotIdMapped: mapping.identity === 'single' && Boolean(mapping.plot_id),
      genotypeMapped: Boolean(mapping.genotype)
    });
  }, [storedRoster, identities, mapping]);

  // "Add field map" on the strip: parse the file, store it on the trial, read it back.
  const handleAddFieldMap = async (file) => {
    setFieldMapBusy(true);
    setFieldMapError(null);
    try {
      const parsed = await readFieldMapFile(file);
      await putRoster(trialId, rosterBody(parsed));
      await mutateRoster();
      Promise.all([mutate(trialKey(trialId)), mutate(trialsKey())]).catch(() => {});
    } catch (error) {
      setFieldMapError(error.message);
    } finally {
      setFieldMapBusy(false);
    }
  };

  const flightsUrl = `/trials/${trialId}/flights`;

  /**
   * Upload: the API records the flight and opens one upload session per file,
   * then the files go straight from this browser to the bucket, in the
   * background (api/uploads.js). This page waits only for the first step, then
   * hands over to the Flights table, where the new flight shows its progress.
   * The upload carries on while the user moves around the app.
   */
  const handleUpload = async () => {
    const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined).map((k) => [k, obj[k]]));
    const captureOption = ALTITUDES.find((a) => a.value === config.capture);

    const meta = {
      flightDate: config.flightDate,
      source: 'ortho',
      capture: config.capture,
      captureLabel: captureOption?.label,
      modelId: model.id,
      modelLabel: model.label, // for display only: the API takes the label from its registry
      plots: plotCount,
      offset,
      insetCm,
      mapping: shapefile ? uploadMapping(mapping, identities) : {},
      ortho: pick(ortho, ['name', 'bytes', 'width', 'height', 'bandCount', 'colourBandCount', 'epsg', 'crs', 'gsdCm']),
      shapefile: shapefile ? pick(shapefile, ['name', 'bytes', 'members', 'featureCount', 'fields', 'epsg', 'crs']) : null
    };
    const files = [{ role: 'ortho', file: ortho.file }, ...(shapefile?.files || []).map((file) => ({ role: 'shapefile', file }))];

    setSubmitError(null);
    setRunning(true);
    try {
      const flight = await startFlightUpload(trialId, meta, files);
      navigate(flightsUrl, { state: { uploaded: { id: flight.id, flightDate: flight.flightDate, source: flight.source } } });
    } catch (error) {
      setSubmitError(error.message);
      setRunning(false);
    }
  };

  // Full width and last, so Upload is the final step, after the shapefile fields.
  const detailsPanel = (
    <Stack sx={{ gap: 2 }}>
      <FlightDetailsPanel
        values={config}
        onChange={setConfig}
        gsdCm={ortho?.gsdCm}
        gsdSource="Read from the orthophoto’s georeferencing."
        uploading={running}
        progress={null}
        canUpload={blockers.length === 0}
        blockers={blockers}
        inputsStaged={Boolean(ortho)}
        actualBands={ortho?.colourBandCount}
        uploadSummary={uploadSummary}
        models={models}
        model={model}
        modelsUnavailable={Boolean(modelsError)}
        onModelChange={setModelId}
        onUpload={handleUpload}
        onOverrideGsd={() => {
          // opens a dialog collecting altitude + sensor + focal length
        }}
      />

      {submitError && (
        <Alert severity="error" variant="outlined" onClose={() => setSubmitError(null)}>
          {submitError}
        </Alert>
      )}
    </Stack>
  );

  return (
    <Grid container rowSpacing={2.5} columnSpacing={2.75}>
      {/* ---- header ---- */}
      <Grid size={12}>
        <PageHeader
          crumbs={[
            { label: 'PlotLytix', to: '/' },
            { label: 'Field Trials', to: '/trials' },
            { label: trial?.name || trialId, to: flightsUrl },
            { label: 'Upload Imagery' }
          ]}
          title="Upload Imagery"
          subtitle={
            trial ? `${trial.crop} · ${trial.site} · ${trial.plots ? `${trial.plots} plots in roster` : 'no plot roster'}` : undefined
          }
          actions={
            <Button size="small" color="secondary" onClick={() => navigate(flightsUrl)}>
              Cancel
            </Button>
          }
        />
      </Grid>

      {/* ---- workspace card: tabs + panel share one border ---- */}
      <Grid size={12}>
        <TrialTabs trialId={trialId} current="flights" flagged={trial?.flagged || 0}>
          <Grid container rowSpacing={2.5} columnSpacing={2.75}>
            {/* ---- do the ortho and the shapefile describe the same ground? ---- */}
            {hasGrid && (
              <Grid size={12}>
                <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
                  <Chip
                    size="small"
                    label={
                      crsBlocked
                        ? `${shapefile.crs} → ${ortho.crs} · cannot convert`
                        : conversion?.status === 'converted'
                          ? `${shapefile.crs} → ${ortho.crs} · converted`
                          : `${ortho.crs} · ortho and .shp agree`
                    }
                    sx={{
                      color: crsBlocked ? 'error.main' : 'success.main',
                      bgcolor: crsBlocked ? 'error.lighter' : 'success.lighter'
                    }}
                  />
                </Stack>
              </Grid>
            )}

            {/* ---- one full-width column: files, preview, shapefile fields, then flight details + upload ---- */}
            <Grid size={12}>
              <Stack sx={{ gap: 2.5 }}>
                <Grid container spacing={2}>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <FileDropCard
                      label="Drop orthophoto"
                      hint=".tif / .tiff — GeoTIFF preferred"
                      accept=".tif,.tiff"
                      icon={<PictureOutlined />}
                      disabled={running}
                      busy={orthoBusy}
                      error={orthoError}
                      staged={
                        ortho && {
                          name: ortho.name,
                          meta: [
                            formatBytes(ortho.bytes),
                            `${ortho.width} × ${ortho.height} px`,
                            `${ortho.bandCount}-band`,
                            ortho.gsdCm ? `${ortho.gsdCm} cm/px` : 'no GSD',
                            ortho.crs
                          ]
                        }
                      }
                      onSelect={handleOrthoSelect}
                      onClear={() => {
                        releaseOrtho(ortho);
                        setOrtho(null);
                        setOrthoError(null);
                      }}
                    />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <FileDropCard
                      label="Drop plot shapefile (optional)"
                      hint=".zip, or select .shp .shx .dbf .prj (and .cpg) together"
                      accept=".zip,.shp,.shx,.dbf,.prj,.cpg"
                      multiple
                      icon={<FileZipOutlined />}
                      disabled={running}
                      busy={shapefileBusy}
                      error={shapefileError}
                      staged={
                        shapefile && {
                          name: shapefile.name,
                          meta: [shapefile.members.join(' '), `${shapefile.featureCount} polygons`, shapefile.crs]
                        }
                      }
                      onSelect={handleShapefileSelect}
                      onClear={() => {
                        setShapefile(null);
                        setShapefileError(null);
                        setMapping(EMPTY_MAPPING);
                      }}
                    />
                  </Grid>
                </Grid>

                {hasGrid ? (
                  <OrthoOverview
                    ortho={ortho}
                    plots={identities.plots}
                    offset={offset}
                    onOffsetChange={setOffset}
                    insetCm={insetCm}
                    onInsetChange={setInsetCm}
                    onComboChange={handleComboChange}
                    gridKey={shapefile}
                    cellLabels={mapping.identity === 'position'}
                    ambiguous={ambiguous}
                    ambiguousRequest={ambiguousRequest}
                    busy={orthoBusy}
                    disabled={running}
                  />
                ) : (
                  <MainCard content={false} sx={NESTED_PANEL}>
                    <Stack sx={{ alignItems: 'center', gap: 1, py: 7, px: 3 }}>
                      <Box sx={{ fontSize: '1.75rem', color: 'text.disabled', display: 'flex' }}>
                        <BorderOuterOutlined />
                      </Box>
                      <Typography variant="subtitle1">Grid alignment preview</Typography>
                      <Typography variant="body2" color="text.secondary" align="center" sx={{ maxWidth: 440 }}>
                        {!ortho && !shapefile && 'Add both an orthophoto and its plot shapefile to check the grid lands on the plots.'}
                        {ortho &&
                          !shapefile &&
                          'Orthophoto staged. Add its plot shapefile to check the plots line up, or upload without one: the flight is stored without a plot grid.'}
                        {!ortho && shapefile && 'Shapefile staged. Add the orthophoto to see where those plots fall.'}
                      </Typography>
                    </Stack>
                  </MainCard>
                )}

                <ShapefileMapping
                  fields={shapefile?.fields || []}
                  mapping={mapping}
                  onMappingChange={setMapping}
                  roster={roster}
                  fieldMap={storedRoster ? { fileName: storedRoster.fileName, count: storedRoster.entries.length } : null}
                  fieldCheck={fieldCheck}
                  fieldMapError={fieldMapError || (rosterLoadError ? `Could not load the field map: ${rosterLoadError.message}` : null)}
                  fieldMapBusy={fieldMapBusy}
                  onAddFieldMap={handleAddFieldMap}
                  uploading={running}
                  positions={hasGrid && plots.length ? identities.grid : null}
                  onShowAmbiguous={() => setAmbiguousRequest((n) => n + 1)}
                  disabled={running || !shapefile}
                />

                {detailsPanel}
              </Stack>
            </Grid>
          </Grid>
        </TrialTabs>
      </Grid>
    </Grid>
  );
}
