import { createApp } from './app.js';

const PORT = 3000;

createApp().listen(PORT, '127.0.0.1', () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
