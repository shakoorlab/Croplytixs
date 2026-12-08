import { useCallback, useEffect, useRef, useState } from 'react';

// project imports
import { FIT, panBy, zoomAt } from 'sections/trials/flight-setup/zoomView';
import { pointInView } from 'sections/trials/overlayGeometry';

export const ZOOM_STEP = 2; // as the setup overview
const WHEEL_ZOOM = 0.01; // per wheel delta unit: a trackpad pinch sends small deltas, a mouse wheel larger ones
const DRAG_SLOP = 4; // screen px: a press that moves more is a drag, not a click

// ==============================|| TRIALS - FIELD ZOOM ||============================== //

/**
 * Zoom and pan for the field picture, the same way as the setup overview
 * (OrthoOverview): Ctrl/Cmd + wheel or a pinch zooms around the pointer, a
 * drag pans when zoomed in, and the view is a zoomView.js { zoom, x, y } in
 * image pixels. A new `resetKey` (the picture's URL) shows the whole field.
 *
 * With no frame or no image size (w or h is 0) nothing is attached and every
 * control does nothing: the corner locator calls it that way.
 */
export default function useFieldZoom(frameElement, w, h, resetKey) {
  const ready = w > 0 && h > 0;

  // The view belongs to one picture: kept with its key, and read as FIT for any other.
  const [viewState, setViewState] = useState({ key: resetKey, view: FIT });
  const view = viewState.key === resetKey ? viewState.view : FIT;
  const updateView = useCallback(
    (change) => setViewState((previous) => ({ key: resetKey, view: change(previous.key === resetKey ? previous.view : FIT) })),
    [resetKey]
  );
  const setView = useCallback((next) => updateView(() => next), [updateView]);

  const dragRef = useRef(null); // { pointerId, x, y } while the view is dragged
  const movedRef = useRef(0); // screen px the last press moved
  const [dragging, setDragging] = useState(false);

  /** The image pixel under a pointer, in view `v`. */
  const pointAt = useCallback(
    (v, event) => {
      const rect = frameElement.getBoundingClientRect();
      return pointInView(v, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height, w, h);
    },
    [frameElement, w, h]
  );

  // A native listener, because React's wheel listener is passive and cannot
  // stop the browser's own page zoom. A plain wheel still scrolls the page.
  useEffect(() => {
    if (!frameElement || !ready) return undefined;
    const handleWheel = (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * WHEEL_ZOOM);
      updateView((v) => zoomAt(v, factor, pointAt(v, event), w, h));
    };
    frameElement.addEventListener('wheel', handleWheel, { passive: false });
    return () => frameElement.removeEventListener('wheel', handleWheel);
  }, [frameElement, ready, updateView, pointAt, w, h]);

  const zoomAtCentre = (factor) => {
    if (ready) updateView((v) => zoomAt(v, factor, [v.x + w / v.zoom / 2, v.y + h / v.zoom / 2], w, h));
  };
  const zoomIn = () => zoomAtCentre(ZOOM_STEP);
  const zoomOut = () => zoomAtCentre(1 / ZOOM_STEP);
  const fit = () => ready && updateView(() => FIT);

  /** True once if the last press moved far enough to be a drag: a drag must not also select a plot. */
  const consumeDrag = useCallback(() => {
    const moved = movedRef.current > DRAG_SLOP;
    movedRef.current = 0;
    return moved;
  }, []);

  const endDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    try {
      frameElement.releasePointerCapture(drag.pointerId);
    } catch {
      // capture already released
    }
    dragRef.current = null;
    setDragging(false);
  };

  const handlers = {
    onPointerDown: (event) => {
      movedRef.current = 0;
      if (!ready || view.zoom <= 1 || event.button !== 0) return;
      frameElement.setPointerCapture(event.pointerId);
      dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      setDragging(true);
    },
    onPointerMove: (event) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const rect = frameElement.getBoundingClientRect();
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      movedRef.current += Math.hypot(dx, dy);
      dragRef.current = { ...drag, x: event.clientX, y: event.clientY };
      updateView((v) => panBy(v, (-dx / rect.width) * (w / v.zoom), (-dy / rect.height) * (h / v.zoom), w, h));
    },
    onPointerUp: endDrag,
    onPointerCancel: endDrag
  };

  return { view, setView, zoomIn, zoomOut, fit, dragging, handlers, consumeDrag };
}
