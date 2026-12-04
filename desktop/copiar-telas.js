// Copia as telas do app da TV (app/src/main/assets) para desktop/telas.
// Assim as duas versões usam exatamente os mesmos arquivos.
const fs = require("fs"), path = require("path");
const de = path.join(__dirname, "..", "app", "src", "main", "assets"), para = path.join(__dirname, "telas");
function copiar(a, b){
  fs.mkdirSync(b, { recursive: true });
  for (const n of fs.readdirSync(a)){
    const x = path.join(a, n), y = path.join(b, n);
    if (fs.statSync(x).isDirectory()) copiar(x, y); else fs.copyFileSync(x, y);
  }
}
fs.rmSync(para, { recursive: true, force: true });
copiar(de, para);
console.log("Telas copiadas de", de);
