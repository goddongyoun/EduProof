import { createService } from './service';
import { createApp } from './app';

const port = Number(process.env.API_PORT ?? 3001);
const service = await createService({ publicDir: 'public' });
const server = createApp(service).listen(port, '127.0.0.1', () => {
  console.log(`EduProof API ready: http://127.0.0.1:${port}`);
  console.log(`Registry: ${service.state.chain.registry}`);
});
function stop() {
  server.close(() => {
    service.close();
    process.exit(0);
  });
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
