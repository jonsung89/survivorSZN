const { transaction } = require('../db/supabase');

const pending = new Set();

async function runScoreJob(name, work, scheduled = false) {
  const skipped = { updated: 0, skipped: true };
  if (pending.has(name)) return skipped;
  pending.add(name);
  try {
    return await transaction(async client => {
      // Transaction-scoped locks also release on disconnect and work with transaction poolers.
      const { rows: [lock] } = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
        ['survivorszn/scoring/' + name]);
      if (!lock.acquired) return skipped;
      if (scheduled) {
        const recent = await client.query(
          "SELECT 1 FROM score_job_runs WHERE name=$1 AND last_success > now() - interval '55 seconds'", [name]);
        if (recent.rowCount) return skipped;
      }
      const result = await work(scheduled);
      await client.query(`INSERT INTO score_job_runs VALUES ($1,clock_timestamp()) ON CONFLICT(name)
        DO UPDATE SET last_success=EXCLUDED.last_success`, [name]);
      return result;
    });
  } finally {
    pending.delete(name);
  }
}

function startScoreJobs(jobs) {
  const tick = () => {
    for (const [name, work] of Object.entries(jobs)) {
      runScoreJob(name, work, true).catch(error => console.error('Scoring job failed', name, error.message));
    }
  };
  tick();
  return setInterval(tick, 60000).unref();
}

module.exports = { runScoreJob, startScoreJobs };
