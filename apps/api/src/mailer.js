const nodemailer = require('nodemailer');

// Com SMTP_HOST definido, envia o e-mail. Sem ele (testes locais),
// mostra o link no terminal da API. Não publique o site sem configurar o SMTP.
async function sendPasswordReset(to, link, minutes) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env;
  if (!SMTP_HOST) {
    console.log(`[recuperação de senha - modo de teste] ${to}: ${link}`);
    return;
  }
  const port = Number(SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465,
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined
  });
  await transport.sendMail({
    from: MAIL_FROM || SMTP_USER,
    to,
    subject: 'Movexa: redefinição de senha',
    text: `Para criar uma nova senha, acesse:\n${link}\n\nO link vale por ${minutes} minutos. Se você não fez este pedido, ignore este e-mail.`
  });
}

module.exports = { sendPasswordReset };
