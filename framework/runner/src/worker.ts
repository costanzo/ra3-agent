import { openReplayCatalog } from '../../runtime/src/bot/catalog-archive';

// Initialize the host SDK before loading the independent Bot bundle.
if (process.argv[3]) openReplayCatalog(process.argv[3], process.argv[4]);
void import('../../runtime/src/bot/worker');
