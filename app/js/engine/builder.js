// Ingang van de nabewerking: ruwe detecties → afspeelbaar resultaat.
//   raw.version === 2  → analysis.js (nieuwe analyse: tracking, rolherkenning, net, teams, …)
//   anders             → builder_legacy.js (oudere bewaarde analyses met al toegewezen track-id's blijven zo werken)
import { analyze } from './analysis.js';
import { buildResult as buildLegacy } from './builder_legacy.js';

export { assignTeams, adjustMatrix, isIdentityAdjust, trackDistance, teamAxisRotation, SMOOTH_SIGMA_S, AUTO_EXTRA_MARGIN_M } from './builder_legacy.js';

export function buildResult(raw, settings, preset = null) {
  if (raw && raw.version === 2) return analyze(raw, settings, preset);
  return buildLegacy(raw, settings, preset);
}
