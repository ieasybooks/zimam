// The 404 page, at an address of a repository or below it: a GitHub address with github.com swapped for zimam.codes.
// It goes on to the app, which opens its page or GitHub's, and the page says so while the app loads. It runs before the
// page shows, so it never says there's nothing here. The form on the home page takes the same addresses (swap.ts).
if (/^\/[\w.-]+\/[\w.-]+(\/|$)/.test(location.pathname)) {
  document.documentElement.classList.add('forwarding')
  document.title = 'Zimam'
  location.replace('https://app.zimam.codes' + location.pathname + location.search + location.hash)
}
