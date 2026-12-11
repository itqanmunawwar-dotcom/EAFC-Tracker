// Standings page settings. Supabase → Project Settings → API Keys.
// Use the PUBLISHABLE (anon) key here: it can only read, so it is safe to be public.
// Never put the secret key in this file.
window.FIFA_CONFIG = {
  url: "https://cputkfllccwwlsrlgetv.supabase.co",   // e.g. "https://abcdefgh.supabase.co"
  key: "sb_publishable_4PEC2aHSreMIKXlbOewmBg_sar5_fbF",   // e.g. "sb_publishable_..."
  title: "FC Nights",
  // Optional, screen share on the Live tab:
  // screenShareRoom: "main",        // room name (everyone on the same name sees each other)
  // iceServers: [                   // add a TURN server here for strict networks, keep STUN too
  //   { urls: "stun:stun.l.google.com:19302" },
  //   { urls: "turn:turn.example.com:3478", username: "user", credential: "pass" },
  // ],
};
