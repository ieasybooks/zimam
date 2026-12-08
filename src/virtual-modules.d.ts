// Modules the Vite configs build: see their plugins.
declare module 'virtual:languages' {
  const table: import('./lib/language-table').LanguageTable
  export default table
}
