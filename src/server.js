require('dotenv').config({ quiet: true });
const { createPool, migrate } = require('./db');
const { createApp } = require('./app');

async function main() {
  const pool = createPool();
  await migrate(pool);
  const port = Number(process.env.PORT) || 3000;
  createApp(pool).listen(port, () => {
    console.log(`Listo is running on http://localhost:${port}`);
  });
}

main().catch((err) => {
  console.error('Failed to start:', err.message);
  process.exit(1);
});
