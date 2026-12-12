import { help, logs, parseArgs, restart, start, status, stop, token, version } from './commands.mjs';

export async function main(argv) {
  const [command = 'help', ...rest] = argv;
  const args = parseArgs(rest);

  switch (command) {
    case 'start':
      return start(args);
    case 'stop':
      return stop();
    case 'restart':
      return restart(args);
    case 'status':
      return status(args);
    case 'logs':
      return logs(args);
    case 'token':
      return token();
    case 'version':
    case '--version':
    case '-v':
      return version();
    case 'help':
    case '--help':
    case '-h':
      return help();
    default:
      console.error(`Unknown command: ${command}`);
      help();
      return 1;
  }
}
