import { escapeHtml } from '../mail/welcome-templates';

export type PasswordPageState =
  | { kind: 'form'; token: string; setup: boolean; brand: string; name: string; email: string; error?: string }
  | { kind: 'done'; brand: string; loginUrl: string | null }
  | { kind: 'invalid' }
  | { kind: 'unavailable' };

/**
 * Shared "set your password" page for products without their own (released) page and for links asked
 * for in the mobile apps. Plain HTML form: helmet's content policy allows no inline script here.
 */
export function passwordPageHtml(state: PasswordPageState): string {
  const { title, body } = content(state);
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(title)} | Odivon</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-content: center; justify-items: center; gap: 20px; padding: 32px 18px; background: #f3f0fa; color: #182039; font: 16px/1.6 Geist, Inter, 'Segoe UI', system-ui, -apple-system, Roboto, Arial, sans-serif; }
    .logo { font-size: 30px; font-weight: 700; letter-spacing: -1.5px; }
    .logo span, .brand { color: #6842c7; }
    main { width: min(440px, calc(100vw - 36px)); display: grid; gap: 16px; padding: 32px; border: 1px solid #dfd8ef; border-radius: 18px; background: #fff; }
    .brand { margin: 0; font-size: 14px; font-weight: 600; }
    h1 { margin: 0; font-size: 26px; line-height: 1.2; letter-spacing: -.6px; font-weight: 600; }
    p { margin: 0; color: #3f4960; overflow-wrap: anywhere; }
    form { display: grid; gap: 16px; }
    label { display: grid; gap: 6px; font-size: 14px; font-weight: 600; }
    input { width: 100%; min-height: 50px; padding: 0 14px; border: 1px solid #b9b0d0; border-radius: 10px; background: #fff; color: #182039; font: inherit; font-weight: 400; }
    input[readonly] { border-style: dashed; color: #5f6a80; }
    .hint { font-size: 13px; color: #5f6a80; }
    .error { padding: 12px 14px; border-radius: 10px; background: #fdecec; color: #9b1c1c; font-size: 14px; }
    .button { display: block; width: 100%; min-height: 52px; padding: 13px 20px; border: 0; border-radius: 10px; background: #6842c7; color: #fff; font: inherit; font-weight: 600; text-align: center; text-decoration: none; cursor: pointer; }
    .button:hover { background: #5834b0; }
    :focus-visible { outline: 2px solid #6842c7; outline-offset: 2px; }
  </style>
</head>
<body>
  <div class="logo">odivon<span>.</span></div>
  <main>
${body}
  </main>
</body>
</html>`;
}

function content(state: PasswordPageState): { title: string; body: string } {
  if (state.kind === 'form') {
    const title = state.setup ? 'Şifrenizi belirleyin' : 'Yeni şifrenizi belirleyin';
    return {
      title,
      body: `    <p class="brand">${escapeHtml(state.brand)}</p>
    <h1>${title}</h1>
    ${state.setup && state.name ? `<p>Hoş geldiniz, ${escapeHtml(state.name)}. Hesabınızı kullanmaya başlamak için bir şifre belirleyin.</p>` : ''}
    <form method="post" action="/api/v1/identity/password">
      <input type="hidden" name="token" value="${escapeHtml(state.token)}">
      <label>Hesabınız<input type="email" name="email" autocomplete="username" readonly value="${escapeHtml(state.email)}"></label>
      <label>Yeni şifre<input type="password" name="password" autocomplete="new-password" required minlength="8" maxlength="128" aria-describedby="hint"></label>
      <p class="hint" id="hint">En az 8 karakter kullanın.</p>
      ${state.error ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>` : ''}
      <button class="button" type="submit">Şifreyi kaydet</button>
      ${state.setup ? '' : '<p class="hint">Bu e-postayla başka Odivon ürünlerine de giriyorsanız yeni şifre onlarda da geçerli olur.</p>'}
    </form>`,
    };
  }
  if (state.kind === 'done') {
    return {
      title: 'Şifreniz hazır',
      body: `    <p class="brand">${escapeHtml(state.brand)}</p>
    <h1>Şifreniz hazır</h1>
    <p>Yeni şifrenizle web'den veya mobil uygulamadan giriş yapabilirsiniz.</p>
    ${state.loginUrl ? `<a class="button" href="${escapeHtml(state.loginUrl)}">Giriş yap</a>` : ''}`,
    };
  }
  if (state.kind === 'invalid') {
    return {
      title: 'Bağlantı geçerli değil',
      body: `    <h1>Bu bağlantı artık geçerli değil</h1>
    <p>Süresi dolmuş veya daha önce kullanılmış. Şifrenizi zaten belirlediyseniz giriş yapabilirsiniz; belirlemediyseniz giriş ekranındaki "Şifremi unuttum" ile yeni bağlantı isteyin.</p>`,
    };
  }
  return {
    title: 'Şu anda tamamlanamıyor',
    body: `    <h1>Şu anda tamamlanamıyor</h1>
    <p>Lütfen biraz sonra e-postanızdaki bağlantıyı yeniden açın.</p>`,
  };
}
