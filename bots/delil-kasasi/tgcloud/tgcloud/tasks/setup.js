import { commands } from '../lib/config.js';
import { runSetup } from '../lib/engine/setup.js';

// npx tgcloud run tasks/setup '{ adminIds: [123], appUrl: "https://app123.tgcloud.ai/" }'
export default async function (input) {
  await runSetup(input, commands);
}
