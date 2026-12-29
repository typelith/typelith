import { startXvfb as start } from '../../../tools/platform-env/xvfb.mjs';

/** x11.mjs connects without authentication (-ac). */
export async function startXvfb() {
  const { child: xvfb, display } = await start({ screen: '640x480x24', args: ['-ac'] });
  return { xvfb, display };
}
