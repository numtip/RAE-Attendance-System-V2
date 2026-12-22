const express = require('express');
const helmet = require('helmet');
const { createContainer } = require('./container');
const { createV1Router } = require('./api/v1');
const { notFound } = require('./middleware/notFound');
const { errorHandler } = require('./middleware/errorHandler');

function createApp(options = {}) {
  const container = options.container || createContainer(options);
  const app = express();
  app.disable('x-powered-by');
  if (container.config.trustProxy) {
    app.set('trust proxy', container.config.trustProxy);
  }
  app.use(helmet());
  app.use('/api/v1/attendance/hip', express.json({ limit: '10mb' }));
  // A leave request may carry up to three 2 MB attachments as base64; only this one route gets the larger body.
  app.post('/api/v1/leave-requests', express.json({ limit: '9mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '32kb' }));
  app.use('/api/v1', createV1Router(container));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
