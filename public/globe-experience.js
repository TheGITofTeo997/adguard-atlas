const STEP_MS = 100;
const LONGITUDE_PER_SECOND = 1;
const OVERVIEW_MAX_ZOOM = 3;

export function createGlobeExperience(map, { isGlobe, isReady, isLocal, hasLocalOverride,
  selectLocal, restoreBasemap, onCinematicChange }) {
  const $ = id => document.getElementById(id);
  const rotate = $('globe-start-rotation');
  const enter = $('globe-enter-cinematic');
  const pause = $('globe-stop-rotation');
  const exit = $('globe-exit-cinematic');
  const restore = $('globe-restore-basemap');
  const actions = $('globe-view-actions');
  const help = $('globe-view-help');
  const controls = $('globe-active-controls');
  const settings = $('settings');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let requested = false;
  let timer = null;
  let previous = 0;
  let cinematic = false;
  const allowed = () => isGlobe() && !document.hidden && !motion.matches && map.getZoom() <= OVERVIEW_MAX_ZOOM;
  const canMove = () => allowed() && isReady() && isLocal();

  function render() {
    const enabled = isGlobe();
    if (!enabled && actions.hidden && controls.hidden && !hasLocalOverride()) return;
    actions.hidden = !enabled;
    rotate.disabled = !allowed() || !isReady();
    rotate.textContent = requested ? 'Pause rotation' : 'Rotate globe (local map)';
    enter.disabled = !isReady();
    pause.hidden = !requested;
    exit.hidden = !cinematic;
    // Leave an explicit way back if an opt-in is revoked after switching styles.
    restore.hidden = !hasLocalOverride();
    controls.hidden = pause.hidden && exit.hidden && restore.hidden;
    help.textContent = motion.matches ? 'Rotation is off because reduced motion is enabled.'
      : map.getZoom() > OVERVIEW_MAX_ZOOM ? 'Zoom out to rotate the globe.'
      : 'Rotation uses a schematic local map and pauses when you interact.';
  }

  function stopRotation() {
    requested = false;
    if (timer !== null) clearInterval(timer);
    timer = null;
    render();
  }

  function setCinematic(next, restoreFocus = false) {
    if (cinematic === next) return;
    cinematic = next;
    onCinematicChange(next);
    render();
    if (next) exit.focus();
    else if (restoreFocus) ($('show-panel').hidden ? $('btn-settings') : $('show-panel')).focus();
  }

  function sync() {
    if (requested && (!allowed() || (timer !== null && !canMove()))) stopRotation();
    if (cinematic && !isGlobe()) setCinematic(false, document.activeElement === exit);
    if (requested && timer === null && canMove()) {
      previous = performance.now();
      timer = setInterval(() => {
        if (!canMove()) { stopRotation(); return; }
        const now = performance.now();
        // Clamp elapsed to avoid a camera jump after a busy frame or suspended tab.
        const distance = Math.min(now - previous, STEP_MS * 1.5) * LONGITUDE_PER_SECOND / 1000;
        previous = now;
        if (map.isMoving()) return;
        const center = map.getCenter();
        map.jumpTo({ center: [((center.lng + distance + 180) % 360 + 360) % 360 - 180, center.lat] });
      }, STEP_MS);
    }
    render();
  }

  const canvas = map.getCanvas();
  rotate.addEventListener('click', () => {
    if (requested) { stopRotation(); return; }
    if (!allowed() || !isReady()) return;
    settings.close();
    requested = true;
    if (!isLocal()) selectLocal();
    sync();
    pause.focus();
  });
  pause.addEventListener('click', () => { stopRotation(); canvas.focus(); });
  restore.addEventListener('click', () => {
    stopRotation();
    restoreBasemap();
    (cinematic ? exit : canvas).focus();
  });
  const surface = map.getContainer();
  for (const event of ['pointerdown', 'wheel', 'keydown']) {
    surface.addEventListener(event, () => { if (requested) stopRotation(); }, {capture:true, passive:true});
  }
  $('btn-settings').addEventListener('click', () => { if (requested) stopRotation(); });
  map.on('zoomend', sync);
  document.addEventListener('visibilitychange', sync);
  motion.addEventListener('change', sync);
  enter.addEventListener('click', () => {
    if (!isGlobe() || !isReady()) return;
    stopRotation();
    settings.close();
    setCinematic(true);
  });
  exit.addEventListener('click', () => setCinematic(false, true));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && cinematic && !event.defaultPrevented) {
      event.preventDefault();
      setCinematic(false, true);
    }
  });
  render();
  return { sync };
}
