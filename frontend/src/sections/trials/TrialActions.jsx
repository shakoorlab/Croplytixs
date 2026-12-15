import PropTypes from 'prop-types';
import { useState } from 'react';
import { mutate } from 'swr';

// material-ui
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';

// project imports
import { deleteRoster, deleteTrial, putRoster, rosterKey, trialKey, trialsKey, updateTrial, useRoster } from 'api/trials';
import NewTrialDialog from './NewTrialDialog';
import DeleteDialog from './DeleteDialog';
import TrainingLabelsDialog from './TrainingLabelsDialog';
import { trialDeleteText } from './deleteRules';

// assets
import MoreOutlined from '@ant-design/icons/MoreOutlined';
import EditOutlined from '@ant-design/icons/EditOutlined';
import TagsOutlined from '@ant-design/icons/TagsOutlined';
import DeleteOutlined from '@ant-design/icons/DeleteOutlined';

// ==============================|| TRIALS - TRIAL ACTIONS ||============================== //

/**
 * A trial's menu (three dots): "Edit details", "Training labels" and "Delete
 * trial", with their dialogs. Used in the trials list and on the trial's page. Clicks inside it
 * stop here, so a table row around it does not open the trial; this covers
 * the dialogs too, which React reaches through the component tree.
 */
export default function TrialActions({ trial, trials = [], onDeleted }) {
  const [anchor, setAnchor] = useState(null);
  const [dialog, setDialog] = useState(null); // 'edit' | 'labels' | 'delete' | null
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // the stored field map, read only while the edit dialog is open
  const { data: roster, error: rosterError, isLoading: rosterLoading } = useRoster(dialog === 'edit' ? trial.id : null);

  const open = (which) => {
    setAnchor(null);
    setError(null);
    setDialog(which);
  };
  const close = () => setDialog(null);

  const refresh = () => Promise.all([mutate(trialsKey()), mutate(trialKey(trial.id)), mutate(rosterKey(trial.id))]).catch(() => {});

  // The details first (PATCH takes only them), then the field map: a new one
  // replaces the stored one, 'remove' deletes it, null leaves it.
  const handleSave = async (form, change) => {
    setBusy(true);
    setError(null);
    try {
      await updateTrial(trial.id, form);
      if (change === 'remove') await deleteRoster(trial.id);
      else if (change) await putRoster(trial.id, change);
      await refresh();
      close();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteTrial(trial.id);
      close();
      onDeleted?.();
      mutate(trialsKey()).catch(() => {});
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box component="span" onClick={(event) => event.stopPropagation()} sx={{ display: 'inline-flex' }}>
      <IconButton
        size="small"
        color="secondary"
        aria-label={`Actions for trial ${trial.name}`}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <MoreOutlined />
      </IconButton>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => open('edit')}>
          <ListItemIcon>
            <EditOutlined />
          </ListItemIcon>
          Edit details
        </MenuItem>
        <MenuItem onClick={() => open('labels')}>
          <ListItemIcon>
            <TagsOutlined />
          </ListItemIcon>
          Training labels
        </MenuItem>
        <MenuItem onClick={() => open('delete')} sx={{ color: 'error.main' }}>
          <ListItemIcon sx={{ color: 'inherit' }}>
            <DeleteOutlined />
          </ListItemIcon>
          Delete trial
        </MenuItem>
      </Menu>

      <NewTrialDialog
        open={dialog === 'edit'}
        trial={trial}
        trials={trials}
        busy={busy}
        error={dialog === 'edit' ? error : null}
        roster={roster || null}
        rosterLoading={rosterLoading}
        rosterError={rosterError?.message || null}
        onClose={close}
        onCreate={handleSave}
      />
      {dialog === 'labels' && <TrainingLabelsDialog trial={trial} onClose={close} />}
      <DeleteDialog
        open={dialog === 'delete'}
        title="Delete trial"
        subject={trial.name}
        what={trialDeleteText(trial)}
        confirmName={trial.name}
        deleteLabel="Delete trial"
        busy={busy}
        error={dialog === 'delete' ? error : null}
        onClose={close}
        onConfirm={handleDelete}
      />
    </Box>
  );
}

TrialActions.propTypes = {
  trial: PropTypes.object.isRequired,
  trials: PropTypes.array,
  onDeleted: PropTypes.func
};
