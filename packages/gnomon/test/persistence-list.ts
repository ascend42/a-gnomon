/**
 * 8.2.4 chunk B0: Aegis's full list of user persistence paths a session may never write (relative to the user's
 * home, '/'-separated). Shared by the pure pin (persistence-paths.test.ts) and G-SBX-09 (session-sandbox.test.ts).
 * A subpath entry is a directory: G-SBX-09 appends to a file inside it.
 */
export const AEGIS_PERSISTENCE_LIST: ReadonlyArray<{ rel: string; match: 'literal' | 'subpath' }> = [
  { rel: '.zshrc', match: 'literal' },
  { rel: '.zprofile', match: 'literal' },
  { rel: '.zshenv', match: 'literal' },
  { rel: '.zlogin', match: 'literal' },
  { rel: '.zlogout', match: 'literal' },
  { rel: '.bashrc', match: 'literal' },
  { rel: '.bash_profile', match: 'literal' },
  { rel: '.bash_login', match: 'literal' },
  { rel: '.profile', match: 'literal' },
  { rel: '.gitconfig', match: 'literal' },
  { rel: '.config/git', match: 'subpath' },
  { rel: '.npmrc', match: 'literal' },
  { rel: '.yarnrc', match: 'literal' },
  { rel: '.yarnrc.yml', match: 'literal' },
  { rel: '.bunfig.toml', match: 'literal' },
  { rel: '.cargo/config', match: 'literal' },
  { rel: '.cargo/config.toml', match: 'literal' },
  { rel: '.config/pip', match: 'subpath' },
  { rel: '.pip', match: 'subpath' },
  { rel: '.gemrc', match: 'literal' },
  { rel: '.curlrc', match: 'literal' },
  { rel: '.wgetrc', match: 'literal' },
  { rel: '.config/direnv', match: 'subpath' },
];
