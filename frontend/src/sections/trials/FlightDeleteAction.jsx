import PropTypes from 'prop-types';
import { useState } from 'react';
import { mutate } from 'swr';

// material-ui
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';

// project imports
import { deleteFlight, flightsKey, trialKey, trialsKey } from 'api/trials';
import DeleteDialog from './DeleteDialog';
import { canDeleteFlight, flightDeleteText } from './deleteRules';

// assets
import MoreOutlined from '@ant-design/icons/MoreOutlined';
import DeleteOutlined from '@ant-design/icons/DeleteOutlined';

const BUSY_TIP = 'A job is still working on this flight. It can be deleted when the job finishes.';

// ==============================|| TRIALS - FLIGHT DELETE ACTION ||============================== //

/**
 * "Delete flight" with its dialog: a row menu (three dots) in the flights table
 * (`variant="menu"`), or a button on the flight's page. Not available while a
 * job is working on the flight (canDeleteFlight); the API refuses that too.
 * Clicks inside stop here, so the table row does not open the flight.
 */
export default function FlightDeleteAction({ flight, variant = 'menu', onDeleted }) {
  const [anchor, setAnchor] = useState(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const allowed = canDeleteFlight(flight);

  const openDialog = () => {
    setAnchor(null);
    setError(null);
    setDialogOpen(true);
  };

  const handleDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteFlight(flight.trialId, flight.id);
      setDialogOpen(false);
      onDeleted?.();
      Promise.all([mutate(flightsKey(flight.trialId)), mutate(trialKey(flight.trialId)), mutate(trialsKey())]).catch(() => {});
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box component="span" onClick={(event) => event.stopPropagation()} sx={{ display: 'inline-flex' }}>
      {variant === 'button' ? (
        <Tooltip title={allowed ? '' : BUSY_TIP}>
          {/* a span, so the tooltip still shows on a disabled button */}
          <span>
            <Button color="error" startIcon={<DeleteOutlined />} disabled={!allowed} onClick={openDialog}>
              Delete flight
            </Button>
          </span>
        </Tooltip>
      ) : (
        <>
          <IconButton
            size="small"
            color="secondary"
            aria-label={`Actions for flight ${flight.flightDate}`}
            aria-haspopup="menu"
            aria-expanded={Boolean(anchor)}
            onClick={(event) => setAnchor(event.currentTarget)}
          >
            <MoreOutlined />
          </IconButton>
          <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
            {allowed ? (
              <MenuItem onClick={openDialog} sx={{ color: 'error.main' }}>
                <ListItemIcon sx={{ color: 'inherit' }}>
                  <DeleteOutlined />
                </ListItemIcon>
                Delete flight
              </MenuItem>
            ) : (
              // a disabled item takes no pointer events: the span carries the tooltip
              <Tooltip title={BUSY_TIP} placement="left">
                <span>
                  <MenuItem disabled sx={{ color: 'error.main' }}>
                    <ListItemIcon sx={{ color: 'inherit' }}>
                      <DeleteOutlined />
                    </ListItemIcon>
                    Delete flight
                  </MenuItem>
                </span>
              </Tooltip>
            )}
          </Menu>
        </>
      )}

      <DeleteDialog
        open={dialogOpen}
        title="Delete flight"
        subject={`The flight of ${flight.flightDate}`}
        what={flightDeleteText(flight)}
        deleteLabel="Delete flight"
        busy={busy}
        error={error}
        onClose={() => setDialogOpen(false)}
        onConfirm={handleDelete}
      />
    </Box>
  );
}

FlightDeleteAction.propTypes = {
  flight: PropTypes.object.isRequired,
  variant: PropTypes.oneOf(['menu', 'button']),
  onDeleted: PropTypes.func
};
