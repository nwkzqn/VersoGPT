require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const OpenAI = require("openai");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, /^image\/(png|jpeg|webp|gif)$/.test(file.mimetype))
});
const sessions = new Map();
const commandsFile = path.join(__dirname, "commands.json");
function readCommands() {
  try { return JSON.parse(fs.readFileSync(commandsFile, "utf8")); }
  catch { return [{name:"/help", description:"Afficher les commandes disponibles."},{name:"/clear",description:"Effacer la conversation."},{name:"/nwpremiummode",description:"Afficher l'espace Premium."}]; }
}
let commands = readCommands();
const saveCommands = () => fs.writeFileSync(commandsFile, JSON.stringify(commands, null, 2));
const secret = process.env.SESSION_SECRET || "development-only-change-this-secret";
function sign(value) { return crypto.createHmac("sha256", secret).update(value).digest("hex"); }
function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").filter(Boolean).map(v => {
    const i=v.indexOf("="); return [v.slice(0,i).trim(), decodeURIComponent(v.slice(i+1).trim())];
  }));
}
function session(req,res,next) {
  const cookies=parseCookies(req); let id=cookies.vg_session;
  if (!id || !/^[a-f0-9]{32}$/.test(id) || cookies.vg_sig !== sign(id)) {
    id=crypto.randomBytes(16).toString("hex");
    res.cookie("vg_session",id,{httpOnly:true,sameSite:"lax",secure:process.env.NODE_ENV==="production",maxAge:7*864e5});
    res.cookie("vg_sig",sign(id),{httpOnly:true,sameSite:"lax",secure:process.env.NODE_ENV==="production",maxAge:7*864e5});
  }
  sessions.set(id,Date.now()); req.sessionId=id; req.isDev=false; next();
}
app.use(helmet({contentSecurityPolicy:{directives:{"default-src":["'self'"],"script-src":["'self'"],"style-src":["'self'","'unsafe-inline'"],"img-src":["'self'","data:","blob:"],"connect-src":["'self'"],"media-src":["'self'","blob:"]}}}));
app.use(express.json({limit:"1mb"}));
app.use(session);
app.use(rateLimit({windowMs:60*1000,limit:40,standardHeaders:true,legacyHeaders:false}));
app.use(express.static(path.join(__dirname,"public")));
const openai = () => {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY_MISSING");
  return new OpenAI({apiKey:process.env.OPENAI_API_KEY});
};
function requireDev(req,res,next) {
  const c=parseCookies(req); const token=c.vg_dev;
  if (!token || token !== sign("dev:"+req.sessionId)) return res.status(401).json({error:"Accès développeur refusé."});
  next();
}
app.post("/api/dev/login",(req,res)=>{
  if (!process.env.DEV_PASSWORD) return res.status(503).json({error:"Le mode développeur n'est pas configuré."});
  if (!req.body || req.body.password !== process.env.DEV_PASSWORD) return res.status(401).json({error:"Mot de passe incorrect."});
  res.cookie("vg_dev",sign("dev:"+req.sessionId),{httpOnly:true,sameSite:"strict",secure:process.env.NODE_ENV==="production",maxAge:12*60*60*1000});
  res.json({ok:true});
});
app.post("/api/dev/logout",(req,res)=>{res.clearCookie("vg_dev");res.json({ok:true});});
app.get("/api/dev/stats",requireDev,(req,res)=>{
  const cutoff=Date.now()-5*60*1000;
  for (const [id,t] of sessions) if(t<cutoff) sessions.delete(id);
  res.json({activeSessions:sessions.size,commands});
});
app.post("/api/dev/commands",requireDev,(req,res)=>{
  const name=String(req.body?.name||"").trim();
  const description=String(req.body?.description||"").trim();
  if(!/^\/[a-z0-9_-]{2,30}$/i.test(name) || !description || description.length>160) return res.status(400).json({error:"Commande ou description invalide."});
  if(commands.some(c=>c.name.toLowerCase()===name.toLowerCase())) return res.status(409).json({error:"Cette commande existe déjà."});
  commands.push({name,description}); saveCommands(); res.json({commands});
});
app.delete("/api/dev/commands/:name",requireDev,(req,res)=>{
  commands=commands.filter(c=>c.name!=="/"+req.params.name.replace(/^\//,"")); saveCommands(); res.json({commands});
});
app.post("/api/chat",upload.single("image"),async(req,res)=>{
  try {
    const prompt=String(req.body?.message||"").trim();
    if(!prompt && !req.file) return res.status(400).json({error:"Écris un message ou ajoute une image."});
    if(prompt.length>12000) return res.status(400).json({error:"Message trop long."});
    const content=[];
    if(prompt) content.push({type:"text",text:prompt});
    if(req.file) content.push({type:"image_url",image_url:{url:`data:${req.file.mimetype};base64,${req.file.buffer.toString("base64")}`}});
    const response=await openai().chat.completions.create({
      model:"gpt-4o-mini",
      messages:[{role:"system",content:"Tu es VersoGPT, un assistant utile, clair et respectueux. Réponds dans la langue de l'utilisateur."},{role:"user",content}],
      max_tokens:1200
    });
    res.json({reply:response.choices?.[0]?.message?.content||"Je n'ai pas reçu de réponse."});
  } catch(e) {
    console.error("Chat error:",e.message);
    const msg=e.message==="OPENAI_API_KEY_MISSING"?"Le service IA n'est pas configuré : ajoute OPENAI_API_KEY dans Render.":"Le service IA est momentanément indisponible. Réessaie dans un instant.";
    res.status(500).json({error:msg});
  }
});
app.get("/api/commands",(req,res)=>res.json({commands:commands.filter(c=>c.name!=="/nwdevmode")}));
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT,()=>console.log(`VersoGPT prêt sur le port ${PORT}`));
