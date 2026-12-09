// Connection to the account service. Both values are public by design: the
// publishable key only allows what the database rules permit. Never put a
// secret or service-role key in this file.
// Leave supabaseUrl empty to run the browser-only preview instead.
window.ASSET_CONFIG = {
  supabaseUrl: 'https://bdpemxeixjsnarntxhty.supabase.co',
  supabaseKey: 'sb_publishable_rS27XS2Kb0Qsc1emwBCxKA_zePwnL5Q',
  google: false, // set to true once Google sign-in is switched on in the Supabase dashboard
  // true: the built-in assets are served from private storage, to signed-in members only.
  // false: they are read from the plain files next to this page (anyone with a link can fetch them).
  privateLibrary: true,
};
// On your own computer only, adding ?preview to the address runs the offline
// stand-in instead (sample accounts kept in this browser, nothing sent anywhere).
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).has('preview')) window.ASSET_CONFIG.supabaseUrl = '';

// The list of built-in assets. With a private library it is fetched after sign-in instead,
// so a visitor who is not a member never receives it.
if (window.ASSET_CONFIG.supabaseUrl && window.ASSET_CONFIG.privateLibrary) window.MANIFEST = { items: [] };
else document.write('<script src="manifest.js"><\/script>');
