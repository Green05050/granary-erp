// Which demo role this browser is playing, if any. Kept apart from the demo itself so that people
// who never open the demo never download it.
const KEY = 'granary.demo-role';
let role: string | null = null;
try { role = localStorage.getItem(KEY); } catch { /* storage is blocked: the demo lasts until the page closes */ }

export const demoRole = () => role;

export function setDemoRole(value: string | null) {
  role = value;
  try {
    if (value) localStorage.setItem(KEY, value);
    else localStorage.removeItem(KEY);
  } catch { /* as above */ }
}
