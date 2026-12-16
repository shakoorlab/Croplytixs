import PropTypes from 'prop-types';
import { useNavigate } from 'react-router-dom';

// material-ui
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import Chip from '@mui/material/Chip';

// project imports
import MainCard from 'components/MainCard';
import { useIsModelManager } from 'api/modelOptions';
import { useModelRequests } from 'api/labelSets';

export const MODEL_TABS = [
  { key: 'registry', label: 'Registry', path: '' },
  { key: 'training', label: 'Training', path: '/training', managerOnly: true },
  { key: 'requests', label: 'Requests', path: '/requests', managerOnly: true }
];

// ==============================|| MODELS - WORKSPACE TABS ||============================== //

/**
 * The back-of-house workspace shell. Same tabbed-card pattern as TrialTabs so
 * the ML engineer's area needs nothing new to learn — but it is its own area,
 * not a tab inside a trial: training data is cross-trial by nature, and a
 * "retrain" button next to a breeder's export button invites accidents.
 *
 * Training and Requests are shown to a Model manager only. Requests has the
 * pending count as a badge.
 */
export default function ModelsTabs({ current = 'registry', disableGutters = false, children }) {
  const navigate = useNavigate();
  const { isManager } = useIsModelManager();
  const { data: pending } = useModelRequests('pending', isManager);
  const tabs = MODEL_TABS.filter((tab) => !tab.managerOnly || isManager);
  const counts = { requests: Array.isArray(pending) ? pending.length : 0 };
  const found = tabs.findIndex((tab) => tab.key === current);
  // A member on /models/training or /models/requests: no tab is selected.
  const index = found >= 0 ? found : false;

  return (
    <MainCard content={false}>
      <Tabs
        value={index}
        onChange={(event, next) => navigate(`/models${tabs[next].path}`)}
        variant="scrollable"
        scrollButtons="auto"
        aria-label="Models workspace"
        sx={{
          mt: 2,
          px: 3,
          borderBottom: 1,
          borderColor: 'divider',
          '& .MuiTabs-indicator': { backgroundColor: 'primary.main', height: 3, borderRadius: '3px 3px 0 0' }
        }}
      >
        {tabs.map((tab) => (
          <Tab
            key={tab.key}
            id={`models-tab-${tab.key}`}
            aria-controls={`models-tabpanel-${tab.key}`}
            sx={{
              fontWeight: 600,
              letterSpacing: '0.01em',
              '&.Mui-selected': { color: 'primary.main' },
              '&:hover': { color: 'primary.main' }
            }}
            label={
              counts[tab.key] ? (
                <Stack direction="row" sx={{ gap: 0.75, alignItems: 'center' }}>
                  {tab.label}
                  <Chip
                    size="small"
                    label={counts[tab.key]}
                    sx={{ height: 18, fontSize: '0.7rem', bgcolor: 'primary.lighter', color: 'primary.main' }}
                  />
                </Stack>
              ) : (
                tab.label
              )
            }
          />
        ))}
      </Tabs>

      <Box
        role="tabpanel"
        id={`models-tabpanel-${current}`}
        aria-labelledby={`models-tab-${current}`}
        sx={disableGutters ? { py: 0 } : { p: 3 }}
      >
        {children}
      </Box>
    </MainCard>
  );
}

ModelsTabs.propTypes = {
  current: PropTypes.oneOf(['registry', 'training', 'requests']),
  disableGutters: PropTypes.bool,
  children: PropTypes.node
};
