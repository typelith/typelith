import { compareVersions } from '../../.vendor/ecosystem/compare-versions/compareVersions.js';
import { validateStrict } from '../../.vendor/ecosystem/compare-versions/validate.js';

for (const version of ['v1.2.3', '1.2.3-beta.2', '1.2.3+build', '1.2.11', '2.0']) {
  console.log(version, validateStrict(version), compareVersions(version, '1.2.3'));
}
