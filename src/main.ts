import { gitHubAt } from './lib/refs'

// A GitHub address with its host swapped for Zimam's opens the same page here. One Zimam has no page for goes on to
// GitHub before the app loads: loading it makes the address the list's.
const away = gitHubAt(location)
if (away) location.replace(away)
else void import('./app')
