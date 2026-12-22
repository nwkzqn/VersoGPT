require("dotenv").config();
const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const OpenAI = require("openai");
const path = require("path");
const fs = require("fs");

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "10mb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));
const PORT = process.env.PORT || 3000;
const PREMIUM_PRICE = "0.99", PREMIUM_CURRENCY = "EUR";
const DATA_FILE = path.join(__dirname, "commands.json");
const clients = new Map();
let commands = [];
try { commands = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); } catch {}
function saveCommands(){ fs.writeFileSync(DATA_FILE, JSON.stringify(commands, null, 2)); }
function getOpenAI(){ if(!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY manquante dans les variables d'environnement."); return new OpenAI({apiKey:process.env.OPENAI_API_KEY}); }
function tokenPayload(req, cookie){ try { return jwt.verify(req.cookies[cookie] || "", process.env.SESSION_SECRET || ""); } catch { return null; } }
function isPremium(req){ return tokenPayload(req,"versogpt_premium")?.premium === true; }
function isDev(req){ return tokenPayload(req,"versogpt_dev")?.dev === true; }
function requireDev(req,res,next){ if(!isDev(req)) return res.status(401).json({error:"Accès développeur requis."}); next(); }
app.get("/api/config",(_req,res)=>res.json({paypalClientId:process.env.PAYPAL_CLIENT_ID||"", devAvailable:!!process.env.DEV_PASSWORD}));
app.get("/api/me",(req,res)=>res.json({premium:isPremium(req),developer:isDev(req)}));
app.post("/api/dev/login",(req,res)=>{
 if(!process.env.DEV_PASSWORD || !process.env.SESSION_SECRET) return res.status(503).json({error:"Configure DEV_PASSWORD et SESSION_SECRET dans les variables secrètes du serveur."});
 if(typeof req.body.password!=="string" || req.body.password!==process.env.DEV_PASSWORD) return res.status(401).json({error:"Mot de passe développeur incorrect."});
 const token=jwt.sign({dev:true},process.env.SESSION_SECRET,{expiresIn:"12h"});
 res.cookie("versogpt_dev",token,{httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"strict",maxAge:12*60*60*1000,path:"/"});
 res.json({ok:true});
});
app.post("/api/dev/logout",(req,res)=>{res.clearCookie("versogpt_dev",{path:"/"});res.json({ok:true});});
app.post("/api/dev/heartbeat",(req,res)=>{const id=String(req.body.id||"").slice(0,80);if(id)clients.set(id,Date.now());for(const [k,t] of clients)if(Date.now()-t>60000)clients.delete(k);res.json({ok:true});});
app.get("/api/dev/stats",requireDev,(req,res)=>{for(const [k,t] of clients)if(Date.now()-t>60000)clients.delete(k);res.json({online:clients.size,commands});});
app.post("/api/dev/commands",requireDev,(req,res)=>{
 const {name,description,response}=req.body||{};
 const cleanName=String(name||"").trim().toLowerCase().replace(/[^a-z0-9_-]/g,"").slice(0,32);
 if(!cleanName || !response || String(response).length>3000) return res.status(400).json({error:"Nom ou réponse invalide."});
 if(commands.some(c=>c.name===cleanName)) return res.status(409).json({error:"Cette commande existe déjà."});
 const item={id:Date.now().toString(36),name:cleanName,description:String(description||"").slice(0,120),response:String(response).slice(0,3000)};
 commands.push(item);saveCommands();res.json({command:item});
});
app.delete("/api/dev/commands/:id",requireDev,(req,res)=>{commands=commands.filter(c=>c.id!==req.params.id);saveCommands();res.json({commands});});

async function paypalAccessToken(){
 const id=process.env.PAYPAL_CLIENT_ID,secret=process.env.PAYPAL_CLIENT_SECRET;
 if(!id||!secret)throw new Error("PayPal n'est pas configuré.");
 const base=process.env.PAYPAL_ENV==="live"?"https://api-m.paypal.com":"https://api-m.sandbox.paypal.com";
 const r=await fetch(`${base}/v1/oauth2/token`,{method:"POST",headers:{Authorization:"Basic "+Buffer.from(`${id}:${secret}`).toString("base64"),"Content-Type":"application/x-www-form-urlencoded"},body:"grant_type=client_credentials"});
 const d=await r.json();if(!r.ok)throw new Error("Authentification PayPal impossible.");return{token:d.access_token,base};
}
app.post("/api/paypal/create-order",async(_req,res)=>{try{const{token,base}=await paypalAccessToken();const r=await fetch(`${base}/v2/checkout/orders`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({intent:"CAPTURE",purchase_units:[{description:"VersoGPT Premium",amount:{currency_code:PREMIUM_CURRENCY,value:PREMIUM_PRICE}}]})});const d=await r.json();if(!r.ok)return res.status(502).json({error:"PayPal n'a pas pu créer le paiement."});res.json({id:d.id});}catch(e){res.status(503).json({error:e.message});}});
app.post("/api/paypal/capture-order",async(req,res)=>{try{const id=String(req.body.orderID||"");if(!id||id.length>100)return res.status(400).json({error:"Commande invalide."});const{token,base}=await paypalAccessToken();const r=await fetch(`${base}/v2/checkout/orders/${encodeURIComponent(id)}/capture`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"}});const d=await r.json();const c=d.purchase_units?.[0]?.payments?.captures?.[0];if(!r.ok||c?.status!=="COMPLETED"||c.amount?.value!==PREMIUM_PRICE||c.amount?.currency_code!==PREMIUM_CURRENCY)return res.status(402).json({error:"Paiement non confirmé."});if(!process.env.SESSION_SECRET)return res.status(503).json({error:"Session sécurisée non configurée."});const t=jwt.sign({premium:true},process.env.SESSION_SECRET,{expiresIn:"30d"});res.cookie("versogpt_premium",t,{httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"lax",maxAge:2592000000,path:"/"});res.json({premium:true});}catch(e){res.status(502).json({error:e.message||"Impossible de confirmer le paiement."});}});

app.post("/api/chat",async(req,res)=>{
 try{
  const messages=Array.isArray(req.body.messages)?req.body.messages.slice(-16):[];
  if(!messages.length)return res.status(400).json({error:"Écris un message."});
  const last=messages[messages.length-1];
  if(last.role==="user"){
   const raw=String(last.text||"").trim();
   if(/^\/createcommande\b/i.test(raw)){
    if(!isDev(req)) return res.status(403).json({error:"Active le mode développeur pour créer une commande."});
    const parts=raw.replace(/^\/createcommande\s*/i,"").split("|").map(x=>x.trim());
    if(parts.length<3 || !parts[0] || !parts[2]) return res.json({reply:"Format : /createcommande nom | description | réponse"});
    const name=parts[0].toLowerCase().replace(/[^a-z0-9_-]/g,"").slice(0,32);
    if(!name) return res.json({reply:"Choisis un nom de commande valide."});
    if(commands.some(c=>c.name===name)) return res.json({reply:"Cette commande existe déjà : /"+name});
    const command={id:Date.now().toString(36),name,description:parts[1].slice(0,120),response:parts.slice(2).join(" | ").slice(0,3000)};
    commands.push(command);saveCommands();return res.json({reply:"Commande /"+name+" créée ! Tu peux maintenant l'utiliser dans le chat."});
   }
   const match=raw.match(/^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i);
   if(match){const command=commands.find(c=>c.name===match[1].toLowerCase());if(command)return res.json({reply:command.response.replaceAll("{texte}",match[2]||"")});}
  }
  const input=messages.map(m=>{const role=m.role==="assistant"?"assistant":"user";const content=[{type:"input_text",text:String(m.text||"").slice(0,6000)}];if(role==="user"&&typeof m.image==="string"&&m.image.startsWith("data:image/")&&m.image.length<6_000_000)content.push({type:"input_image",image_url:m.image});return{role,content};});
  const response=await getOpenAI().responses.create({model:process.env.OPENAI_MODEL||"gpt-4.1-mini",instructions:"Tu es VersoGPT, un assistant IA utile, chaleureux et clair. Réponds dans la langue de l'utilisateur. Explique quand tu n'es pas certain.",input});
  res.json({reply:response.output_text||"Je n'ai pas réussi à formuler une réponse."});
 }catch(e){console.error("Chat error:",e);res.status(500).json({error:e.message||"La réponse IA a échoué."});}
});
app.post("/api/image",async(req,res)=>{try{const prompt=String(req.body.prompt||"").trim().slice(0,2000);if(!prompt)return res.status(400).json({error:"Décris l'image souhaitée."});const client=getOpenAI();const result=await client.images.generate({model:"gpt-image-1",prompt,size:"1024x1024",quality:isPremium(req)?"high":"medium"});const b64=result.data?.[0]?.b64_json;if(!b64)return res.status(502).json({error:"Aucune image reçue du service IA."});res.json({image:`data:image/png;base64,${b64}`});}catch(e){console.error("Image error:",e);res.status(500).json({error:e.message||"La génération d'image a échoué."});}});
app.get("*",(_req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT,()=>console.log(`VersoGPT prêt sur le port ${PORT}`));
