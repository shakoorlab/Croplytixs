import PropTypes from 'prop-types';

// project imports
import PageHeader from 'components/PageHeader';

// ==============================|| MODELS - PAGE HEADER ||============================== //

/** Header shared by the Models tabs: the crumb trail, the title and any page actions. */
export default function ModelsHeader({ title = 'Models', subtitle, crumbs = [], actions }) {
  return (
    <PageHeader
      crumbs={[{ label: 'PlotLytix', to: '/' }, { label: 'Models', to: '/models' }, ...crumbs]}
      title={title}
      subtitle={subtitle}
      actions={actions}
    />
  );
}

ModelsHeader.propTypes = {
  title: PropTypes.node,
  subtitle: PropTypes.node,
  crumbs: PropTypes.array,
  actions: PropTypes.node
};
