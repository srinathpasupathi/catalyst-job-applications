'use strict';
// Usage: node test/preview.js [port]. The app with the stand-in for Catalyst. Nothing is saved.
const { start, pdf, ANNA } = require('./helpers');
(async () => {
  const app = await start(Number(process.argv[2] || 3400));
  const staff = (where, body) => app.call('POST', where, { key: ANNA, body });
  const { json: job } = await staff('/staff/jobs', { title: 'Baker', place: 'Lisbon', description: 'Bread and pastry, early shift.\nFour days a week.' });
  await staff('/staff/jobs', { title: 'Shop assistant with a rather long title for small screens', place: 'Porto', description: 'Weekends.' });
  for (const name of ['Kim Example', 'Ana <b>Example</b>', 'Noor Example']) {
    await app.call('POST', `/jobs/${job.id}/applications`, { body: { name, email: `${name.slice(0, 3).toLowerCase()}@example.com`, message: 'Hello,\nI bake every day.', cv_base64: pdf().toString('base64') } });
  }
  console.log(`${app.url} and ${app.url}/staff, staff key ${ANNA}`);
})();
