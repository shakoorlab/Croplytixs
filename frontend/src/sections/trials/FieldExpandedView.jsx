import PropTypes from 'prop-types';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

// material-ui
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';

// project imports
import { FieldFrame } from 'sections/trials/FlightProcessing';
import QcChip from 'sections/trials/QcChip';
import { stepPlot } from 'sections/trials/overlayGeometry';
import { arrowStep, isTextEntry, scrollWithin } from 'sections/trials/plotSteps';
import { formatCm2 } from 'sections/trials/plotEstimate';
import { plotName } from 'sections/trials/reviewer/fieldGeometry';

// assets
import CloseOutlined from '@ant-design/icons/CloseOutlined';
import LeftOutlined from '@ant-design/icons/LeftOutlined';
import RightOutlined from '@ant-design/icons/RightOutlined';

// Next and previous plot besides ↑ ↓: ← →, and J / K as in many list views.
const STEP_KEYS = { ArrowRight: 1, ArrowLeft: -1, j: 1, J: 1, k: -1, K: -1 };

// ==============================|| TRIALS - FIELD EXPANDED VIEW ||============================== //

/**
 * The field picture on the whole screen, to go through the plots one by one:
 * the zoomable picture on the left and the plots in table order (`items`) on
 * the right. Previous / Next, the arrows and J / K step through `items`. With
 * "Zoom to plot" on, each step zooms to its plot; off, the view stays and only
 * the outline moves. A click on empty ground does nothing here, so a missed
 * plot does not lose the place. Esc closes it and keeps the selection.
 *
 * The keys listen on the window while it is open, not on its content: the
 * dialog keeps moving focus to its own container (on open, and when a focused
 * button becomes disabled), and a key there never reaches the content.
 * `details` (the flight page's plot details row) goes under the picture.
 */
export default function FieldExpandedView({
  open,
  onClose,
  url,
  version,
  field = null,
  plots,
  items,
  selectedId = null,
  onSelect,
  flightLabel,
  reviewerHref = null,
  reviewerNote = '',
  details = null,
  onExited
}) {
  const navigate = useNavigate();
  const [zoomToPlot, setZoomToPlot] = useState(true);
  const [list, setList] = useState(null);

  const ids = items.map((plot) => plot.plotId);
  const index = selectedId == null ? -1 : ids.indexOf(selectedId);
  const selectedPlot = selectedId == null ? null : plots.find((plot) => plot.plotId === selectedId) || null;
  const previousId = stepPlot(ids, selectedId, -1);
  const nextId = stepPlot(ids, selectedId, 1);

  let position = `${items.length} plots`;
  if (selectedPlot)
    position = index >= 0 ? `Plot ${plotName(selectedPlot)} · ${index + 1} of ${items.length}` : `Plot ${plotName(selectedPlot)}`;

  const step = (delta) => {
    const plotId = stepPlot(ids, selectedId, delta);
    if (plotId != null) onSelect(plotId); // the details row announces it
  };

  // ↑ ↓ follow arrowStep's rules; with nothing selected the step itself picks
  // the first (↓) or last (↑) plot. ← → J K need only no modifier and no typing.
  const handleKey = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const active = document.activeElement;
    if (isTextEntry(active)) return;
    const delta =
      event.key === 'ArrowUp' || event.key === 'ArrowDown'
        ? arrowStep(event, { hasSelection: true, activeElement: active })
        : STEP_KEYS[event.key];
    if (!delta) return;
    event.preventDefault();
    step(delta);
  };
  const keyRef = useRef(handleKey);
  useEffect(() => {
    keyRef.current = handleKey;
  });
  useEffect(() => {
    if (!open) return undefined;
    const listener = (event) => keyRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [open]);

  // Keep the selected plot in sight in the list. `list` is the element that
  // scrolls (overflow auto, its height bounded by the column), and only it
  // moves: never the page behind the dialog.
  useEffect(() => {
    if (!list || selectedId == null) return;
    const row = Array.from(list.querySelectorAll('[data-plot-id]')).find((element) => element.dataset.plotId === selectedId);
    scrollWithin(list, row);
  }, [list, selectedId]);

  return (
    <Dialog fullScreen open={open} onClose={onClose} aria-labelledby="field-expanded-title" slotProps={{ transition: { onExited } }}>
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
        {/* ---- top bar: one row ---- */}
        <Stack
          direction="row"
          sx={{ px: 2, py: 1, gap: 1.5, alignItems: 'center', minHeight: 56, borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}
        >
          <Typography id="field-expanded-title" variant="h5" noWrap sx={{ minWidth: 0 }}>
            Field picture · {flightLabel} · version {version}
          </Typography>
          <Typography variant="body2" color="text.secondary" noWrap sx={{ flexShrink: 0 }}>
            {position}
          </Typography>
          <Typography variant="caption" color="text.disabled" noWrap sx={{ flexShrink: 0 }}>
            ↑ ↓ step through plots
          </Typography>
          <Box sx={{ flex: 1 }} />
          <Button size="small" color="secondary" startIcon={<LeftOutlined />} disabled={previousId == null} onClick={() => step(-1)}>
            Previous
          </Button>
          <Button size="small" color="secondary" endIcon={<RightOutlined />} disabled={nextId == null} onClick={() => step(1)}>
            Next
          </Button>
          <FormControlLabel
            control={<Switch size="small" checked={zoomToPlot} onChange={(event) => setZoomToPlot(event.target.checked)} />}
            label="Zoom to plot"
            slotProps={{ typography: { variant: 'body2', noWrap: true } }}
            sx={{ mr: 0, flexShrink: 0 }}
          />
          <Tooltip title={reviewerHref ? '' : reviewerNote}>
            {/* a disabled button gets no pointer events: the span carries the tooltip */}
            <span>
              <Button
                size="small"
                variant="contained"
                disabled={!reviewerHref}
                onClick={() => navigate(reviewerHref)}
                sx={{ whiteSpace: 'nowrap' }}
              >
                Open in Reviewer
              </Button>
            </span>
          </Tooltip>
          <IconButton aria-label="Close" onClick={onClose}>
            <CloseOutlined />
          </IconButton>
        </Stack>

        {/* ---- body: the picture, and the list with its own scroll ---- */}
        <Box sx={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <Box sx={{ flex: 1, minWidth: 0, p: 1.5, display: 'flex', alignItems: 'center', bgcolor: 'background.default' }}>
            <Box sx={{ width: '100%' }}>
              {url ? (
                <FieldFrame
                  url={url}
                  alt={`Field overlay, version ${version}, expanded`}
                  field={field}
                  plots={plots}
                  selectedId={selectedId}
                  maxHeight="calc(100vh - 190px)"
                  onPick={(plotId) => plotId != null && onSelect(plotId)}
                  zoomable
                  focusId={selectedId}
                  followFocus={zoomToPlot}
                  zoomKeysOn={open ? window : null}
                />
              ) : (
                <Skeleton variant="rectangular" height={480} sx={{ borderRadius: 1 }} />
              )}
              {details}
            </Box>
          </Box>
          <Box
            sx={{
              width: 280,
              flexShrink: 0,
              borderLeft: 1,
              borderColor: 'divider',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0
            }}
          >
            {selectedPlot && index < 0 && (
              <Typography variant="caption" color="warning.dark" sx={{ px: 1.5, py: 1, borderBottom: 1, borderColor: 'divider' }}>
                Plot {plotName(selectedPlot)} is hidden by the current filter.
              </Typography>
            )}
            <Box ref={setList} sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
              {items.length === 0 ? (
                <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
                  No plots match the current filter.
                </Typography>
              ) : (
                items.map((plot) => {
                  const isSelected = plot.plotId === selectedId;
                  return (
                    <ListItemButton
                      key={plot.plotId}
                      dense
                      selected={isSelected}
                      aria-current={isSelected ? 'true' : undefined}
                      data-plot-id={plot.plotId}
                      onClick={() => onSelect(plot.plotId)}
                      sx={{ gap: 1, py: 0.25, ...(isSelected && { boxShadow: (theme) => `inset 3px 0 0 ${theme.palette.primary.main}` }) }}
                    >
                      <Typography variant="body2" sx={{ fontWeight: 600, flex: 1, minWidth: 0 }} noWrap>
                        {plotName(plot)}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatCm2(plot.areaCm2)} cm²
                      </Typography>
                      <QcChip qc={plot.qc} edited={plot.decision?.edited} audit={plot.audit} />
                    </ListItemButton>
                  );
                })
              )}
            </Box>
          </Box>
        </Box>
      </Box>
    </Dialog>
  );
}

FieldExpandedView.propTypes = {
  open: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  url: PropTypes.string,
  version: PropTypes.number.isRequired,
  field: PropTypes.object,
  plots: PropTypes.array.isRequired,
  items: PropTypes.array.isRequired,
  selectedId: PropTypes.string,
  onSelect: PropTypes.func.isRequired,
  flightLabel: PropTypes.string.isRequired,
  reviewerHref: PropTypes.string,
  reviewerNote: PropTypes.string,
  details: PropTypes.node,
  onExited: PropTypes.func
};
