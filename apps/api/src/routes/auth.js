const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const prisma = require('../db');
const { requireAuth } = require('../auth');
const { sendPasswordReset } = require('../mailer');
const { INSTITUTIONS, findInstitution } = require('../institutions');

const router = express.Router();
const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
  password: z.string().min(10).max(72),
  course: z.string().trim().min(2).max(120),
  location: z.string().trim().min(2).max(120)
});
const publicUser = ({ passwordHash, resetTokenHash, resetTokenExpiresAt, ...user }) => user;
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const RESET_MINUTES = 30;
const tokenFor = (user) => jwt.sign({ sub: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });

router.post('/register', async (req, res, next) => {
  try {
    const data = registerSchema.parse(req.body);
    const email = data.email.toLowerCase();
    const institution = findInstitution(email);
    if (!institution) {
      return res.status(400).json({ error: `Use seu e-mail institucional (${Object.keys(INSTITUTIONS).join(', ')}).` });
    }
    const { password, ...userData } = data;
const passwordHash = await bcrypt.hash(password, 12);

const user = await prisma.user.create({
  data: {
    ...userData,
    institution,
    email,
    passwordHash
  }
});
    res.status(201).json({ user: publicUser(user), token: tokenFor(user) });
  } catch (error) {
    if (error.code === 'P2002') return res.status(409).json({ error: 'Este e-mail já está cadastrado.' });
    next(error);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const data = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: data.email.toLowerCase() } });
    if (!user || !(await bcrypt.compare(data.password, user.passwordHash))) return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
    if (user.isBlocked) return res.status(403).json({ error: 'Esta conta está bloqueada. Entre em contato com o suporte.' });
    res.json({ user: publicUser(user), token: tokenFor(user) });
  } catch (error) { next(error); }
});

router.post('/forgot-password', async (req, res, next) => {
  try {
    const { email } = z.object({ email: z.string().trim().email().max(254) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

    if (user && !user.isBlocked) {
      const token = crypto.randomBytes(32).toString('hex');
      await prisma.user.update({
        where: { id: user.id },
        data: { resetTokenHash: hashToken(token), resetTokenExpiresAt: new Date(Date.now() + RESET_MINUTES * 60 * 1000) }
      });
      const origin = (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',')[0].trim();
      // Sem await: o tempo de resposta não revela se a conta existe.
      sendPasswordReset(user.email, `${origin}/#redefinir=${token}`, RESET_MINUTES)
        .catch((error) => console.error('Falha ao enviar e-mail de recuperação:', error.message));
    }

    // Mesma resposta para e-mails cadastrados ou não.
    res.json({ message: 'Se este e-mail estiver cadastrado, você receberá um link para criar uma nova senha.' });
  } catch (error) { next(error); }
});

router.post('/reset-password', async (req, res, next) => {
  try {
    const { token, password } = z.object({ token: z.string().length(64), password: z.string().min(10).max(72) }).parse(req.body);
    const passwordHash = await bcrypt.hash(password, 12);
    // Atualização condicional: o link só funciona uma vez e dentro do prazo.
    const updated = await prisma.user.updateMany({
      where: { resetTokenHash: hashToken(token), resetTokenExpiresAt: { gt: new Date() } },
      data: { passwordHash, resetTokenHash: null, resetTokenExpiresAt: null }
    });
    if (updated.count !== 1) return res.status(400).json({ error: 'Link inválido ou expirado. Peça um novo.' });
    res.json({ message: 'Senha alterada. Entre com a nova senha.' });
  } catch (error) { next(error); }
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
    if (!user || user.isBlocked) return res.status(401).json({ error: 'Conta indisponível.' });
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
});


router.patch('/me', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(100),
      institution: z.string().trim().min(2).max(150),
      course: z.string().trim().min(2).max(120),
      location: z.string().trim().min(2).max(120)
    }).strict();

    const data = schema.parse(req.body);

    const user = await prisma.user.update({
      where: { id: req.user.sub },
      data
    });

    res.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});
module.exports = router;
