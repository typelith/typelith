import { Cron } from '../../.vendor/ecosystem/croner/croner.js';

for (const zone of ['UTC', 'America/New_York', 'Asia/Kathmandu']) {
  const job = new Cron('15 9 * * MON-FRI', { timezone: zone });
  for (const date of job.nextRuns(4, new Date('2024-03-07T12:00:00Z'))) {
    console.log(zone, date.toISOString());
  }
}
