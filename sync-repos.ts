import { syncRepos } from "./src/sync-repos";
import { log } from "./src/utils";

const configArg = process.argv[2];

syncRepos(configArg).catch((err) => {
  log.error(err.message);
  process.exit(1);
});
