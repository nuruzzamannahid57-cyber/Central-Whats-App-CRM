import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  transport:
    process.env.NODE_ENV === 'development' && !process.env.LOG_NO_TRANSPORT
      ? { target: 'pino/file', options: { destination: 1 } }
      : undefined,
});

export default logger;
