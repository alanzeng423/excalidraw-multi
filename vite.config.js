import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const LATIN_RANGE =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const LATIN_EXT_RANGE =
  "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF";

const CUSTOM_ENGLISH_FONTS = [
  {
    id: 10,
    family: "Shantell Sans",
    metrics: { unitsPerEm: 1000, ascender: 950, descender: -300, lineHeight: 1.25 },
    iconVar: "Nr",
    faces: [
      {
        uri: "./fonts/Custom/ShantellSans-latin-ext.woff2",
        descriptors: { unicodeRange: LATIN_EXT_RANGE },
      },
      {
        uri: "./fonts/Custom/ShantellSans-latin.woff2",
        descriptors: { unicodeRange: LATIN_RANGE },
      },
    ],
  },
  {
    id: 11,
    family: "Google Sans",
    metrics: { unitsPerEm: 1000, ascender: 960, descender: -250, lineHeight: 1.25 },
    iconVar: "la",
    faces: [
      {
        uri: "./fonts/Custom/GoogleSans-latin-ext.woff2",
        descriptors: { unicodeRange: LATIN_EXT_RANGE },
      },
      {
        uri: "./fonts/Custom/GoogleSans-latin.woff2",
        descriptors: { unicodeRange: LATIN_RANGE },
      },
    ],
  },
  {
    id: 12,
    family: "Open Sans",
    metrics: { unitsPerEm: 2048, ascender: 2189, descender: -600, lineHeight: 1.35 },
    iconVar: "la",
    faces: [
      {
        uri: "./fonts/Custom/OpenSans-latin-ext.woff2",
        descriptors: { unicodeRange: LATIN_EXT_RANGE },
      },
      {
        uri: "./fonts/Custom/OpenSans-latin.woff2",
        descriptors: { unicodeRange: LATIN_RANGE },
      },
    ],
  },
  {
    id: 13,
    family: "Playwrite AR Guides",
    metrics: { unitsPerEm: 1000, ascender: 1100, descender: -400, lineHeight: 1.5 },
    iconVar: "Nr",
    faces: [{ uri: "./fonts/Custom/PlaywriteARGuides.woff2" }],
  },
  {
    id: 14,
    family: "Bentham",
    metrics: { unitsPerEm: 1000, ascender: 890, descender: -260, lineHeight: 1.2 },
    iconVar: "Cd",
    faces: [
      {
        uri: "./fonts/Custom/Bentham-latin-ext.woff2",
        descriptors: { unicodeRange: LATIN_EXT_RANGE },
      },
      {
        uri: "./fonts/Custom/Bentham-latin.woff2",
        descriptors: { unicodeRange: LATIN_RANGE },
      },
    ],
  },
  {
    // Calibri (personal-use build). Single full font file, no unicode-range split.
    id: 15,
    family: "Calibri",
    metrics: { unitsPerEm: 2048, ascender: 1536, descender: -512, lineHeight: 1.22 },
    iconVar: "la",
    faces: [{ uri: "./fonts/Custom/Calibri.woff2" }],
  },
];

function parseLxgwWenkaiSubsets() {
  const pkgDir = path.resolve(
    __dirname,
    "node_modules/lxgw-wenkai-screen-webfont"
  );
  const cssPath = path.join(pkgDir, "lxgwwenkaigbscreen.css");
  const css = fs.readFileSync(cssPath, "utf8");
  const entries = [];
  const blockRe = /@font-face\s*\{([^}]+)\}/g;
  let match;
  while ((match = blockRe.exec(css)) !== null) {
    const body = match[1];
    const urlMatch = body.match(/url\(['"]?\.\/files\/([^'")]+)['"]?\)/);
    const rangeMatch = body.match(/unicode-range:\s*([^;}\n]+)/i);
    if (urlMatch && rangeMatch) {
      const filename = urlMatch[1].trim();
      entries.push({
        filename,
        uri: `./fonts/LXGWWenKai/${filename}`,
        descriptors: { unicodeRange: rangeMatch[1].trim() },
      });
    }
  }
  if (entries.length === 0) {
    throw new Error("Failed to parse LXGW WenKai Screen font subsets");
  }
  return { pkgDir, entries };
}

function excalidrawCustomFontsPlugin() {
  const { pkgDir, entries } = parseLxgwWenkaiSubsets();
  const lxgwList = JSON.stringify(
    entries.map(({ uri, descriptors }) => ({ uri, descriptors }))
  );

  const fontFamilyAdditions = CUSTOM_ENGLISH_FONTS.map(
    (f) => `,${JSON.stringify(f.family)}:${f.id}`
  ).join("");

  const fallbackCases = CUSTOM_ENGLISH_FONTS.map((f) => `case ${f.id}:`).join("");

  const metadataAdditions = CUSTOM_ENGLISH_FONTS.map(
    (f) => `,[${f.id}]:{metrics:${JSON.stringify(f.metrics)},icon:${f.iconVar}}`
  ).join("");

  const initRegistrations = CUSTOM_ENGLISH_FONTS.map(
    (f) => `,n(${JSON.stringify(f.family)},...${JSON.stringify(f.faces)})`
  ).join("");

  const patchCode = (code) => {
    // Patch Excalidraw wysiwyg focus/blur guards in index.js so LiveMarkdownEditor (.md-live-editor-root)
    // can edit rich Markdown/tables in real time without the hidden textarea stealing focus.
    if (code.includes("excalidraw-wysiwyg")) {
      let out = code;
      const kPattern =
        /k=F=>\{window\.removeEventListener\("pointerup",k\);let O=F\?\.target,j=O instanceof HTMLElement&&O\.classList\.contains\("properties-trigger"\);setTimeout\(\(\)=>\{d\.onblur=I,j\|\|d\.focus\(\)\}\)\}/;
      const mPattern =
        /let j=O instanceof HTMLElement&&O\.classList\.contains\("properties-trigger"\);/;
      const nPattern =
        /N=l\.scene\.onUpdate\(\(\)=>\{m\(\),!!document\.activeElement\?\.closest\("\.properties-content"\)\|\|d\.focus\(\)\}\)/;
      if (kPattern.test(out) && mPattern.test(out) && nPattern.test(out)) {
        out = out.replace(
          kPattern,
          `k=F=>{window.removeEventListener("pointerup",k);let O=F?.target,_live=Boolean(globalThis.__EXCALIDRAW_MD__?.enabled&&globalThis.__EXCALIDRAW_MD__?.liveEdit),j=O instanceof HTMLElement&&(O.classList.contains("properties-trigger")||Boolean(O.closest(".md-live-editor-root")));setTimeout(()=>{d.onblur=_live?null:I,(_live||j)||d.focus()})}`
        );
        out = out.replace(
          mPattern,
          `let j=O instanceof HTMLElement&&(O.classList.contains("properties-trigger")||Boolean(O.closest(".md-live-editor-root")));`
        );
        out = out.replace(
          nPattern,
          `N=l.scene.onUpdate(()=>{m(),(Boolean(globalThis.__EXCALIDRAW_MD__?.enabled&&globalThis.__EXCALIDRAW_MD__?.liveEdit)||!!document.activeElement?.closest(".properties-content,.md-live-editor-root"))||d.focus()})`
        );
        return out;
      }
    }

    const initPattern = /n\("Virgil",\.\.\.(\w+)\),n\(Mn,\.\.\.(\w+)\)/;
    if (!initPattern.test(code)) return null;

    let out = code;

    // 1. Add custom English fonts to FONT_FAMILY map
    const ffPattern =
      /Ie=\{Virgil:1,Helvetica:2,Cascadia:3,Excalifont:5,Nunito:6,"Lilita One":7,"Comic Shanns":8,"Liberation Sans":9\}/;
    if (!ffPattern.test(out)) {
      throw new Error("Could not find Excalidraw FONT_FAMILY map to patch");
    }
    out = out.replace(
      ffPattern,
      `Ie={Virgil:1,Helvetica:2,Cascadia:3,Excalifont:5,Nunito:6,"Lilita One":7,"Comic Shanns":8,"Liberation Sans":9${fontFamilyAdditions}}`
    );

    // 2. Include LXGW WenKai fallback for Excalifont + all custom English fonts
    const fbPattern =
      /bo=e=>\{switch\(e\)\{case Ie\.Excalifont:return\[Mn,Tn\];default:return\[Tn\]\}\}/;
    if (!fbPattern.test(out)) {
      throw new Error("Could not find Excalidraw font fallback helper to patch");
    }
    out = out.replace(
      fbPattern,
      `bo=e=>{switch(e){case Ie.Excalifont:${fallbackCases}return[Mn,Tn];default:return[Tn]}}`
    );

    // 3. Add FONT_METADATA entries (metrics + icon) for custom English fonts
    const metaPattern =
      /\[Ie\["Comic Shanns"\]\]:\{metrics:\{unitsPerEm:1e3,ascender:750,descender:-250,lineHeight:1\.25\},icon:Ua\}/;
    if (!metaPattern.test(out)) {
      throw new Error("Could not find Excalidraw FONT_METADATA map to patch");
    }
    out = out.replace(metaPattern, (m) => `${m}${metadataAdditions}`);

    // 4. Replace Xiaolai with LXGW WenKai Screen and register the 5 custom English fonts
    out = out.replace(
      initPattern,
      `n("Virgil",...$1),n(Mn,...${lxgwList})${initRegistrations}`
    );

    // 4b. Independent CJK font stack resolution for ea() and Ee()
    const eaEePattern =
      /ea=\(\{fontFamily:e\}\)=>\{for\(let\[t,n\]of Object\.entries\(Ie\)\)if\(n===e\)return`\$\{t\}\$\{bo\(n\)\.map\(r=>`, \$\{r\}`\)\.join\(""\)\}`;return Tn\},Ee=\(\{fontSize:e,fontFamily:t\}\)=>`\$\{e\}px \$\{ea\(\{fontFamily:t\}\)\}`/;
    if (!eaEePattern.test(out)) {
      throw new Error("Could not find Excalidraw ea/Ee font string helpers to patch");
    }
    out = out.replace(
      eaEePattern,
      `ea=(_arg)=>{const e=_arg?.fontFamily;const _cjk=globalThis.__EXCALIDRAW_CJK__?.resolveFamily(_arg?.customData?.cjkFont,_arg?.id);for(let[t,n]of Object.entries(Ie))if(n===e)return _cjk?\`\${t}, \${_cjk}, \${Tn}\`:\`\${t}\${bo(n).map(r=>\`, \${r}\`).join("")}\`;return _cjk?\`\${_cjk}, \${Tn}\`:Tn},Ee=(_arg)=>\`\${_arg?.fontSize}px \${ea(_arg)}\``
    );

    // 5. Native Markdown hooks for Excalidraw text measurement, wrapping, Canvas draw, cache, and SVG export
    const enPattern = /En=\(e,t\)=>\(Ao\|\|\(Ao=new oa\),Ao\.getLineWidth\(e,t\)\)/;
    if (!enPattern.test(out)) {
      throw new Error("Could not find Excalidraw En line-width helper to patch");
    }
    out = out.replace(
      enPattern,
      `En=(e,t)=>{Ao||(Ao=new oa);const _md=globalThis.__EXCALIDRAW_MD__;if(_md?.enabled)return _md.measureLineWidth(Ao.canvas.getContext("2d"),e,t,Ot());return Ao.getLineWidth(e,t)}`
    );

    const ddPattern =
      /Dd=\(e,t\)=>\{let n=aa\(e\),r=0;return n\.forEach\(o=>\{r=Math\.max\(r,En\(o,t\)\)\}\),r\}/;
    if (!ddPattern.test(out)) {
      throw new Error("Could not find Excalidraw Dd block-width helper to patch");
    }
    out = out.replace(
      ddPattern,
      `Dd=(e,t)=>{const _md=globalThis.__EXCALIDRAW_MD__;if(_md?.enabled&&_md.measureBlockWidth){Ao||(Ao=new oa);return _md.measureBlockWidth(Ao.canvas.getContext("2d"),aa(e),t,Ot())}let n=aa(e),r=0;return n.forEach(o=>{r=Math.max(r,En(o,t))}),r}`
    );

    const wrapPattern =
      /en=\(e,t,n\)=>\{if\(!Number\.isFinite\(n\)\|\|n<0\)return e;let r=\[\],o=e\.split\(`\r?\n`\);for\(let i of o\)\{if\(En\(i,t\)<=n\)\{r\.push\(i\);continue\}let s=Y6\(i,t,n\);r\.push\(\.\.\.s\)\}return r\.join\(`\r?\n`\)\}/;
    if (!wrapPattern.test(out)) {
      throw new Error("Could not find Excalidraw en wrapText helper to patch");
    }
    out = out.replace(
      wrapPattern,
      (orig) =>
        `en=(e,t,n)=>{const _md=globalThis.__EXCALIDRAW_MD__;if(_md?.enabled&&_md.wrapMarkdownText){Ao||(Ao=new oa);return _md.wrapMarkdownText(Ao.canvas.getContext("2d"),e,t,n,Ot())}return (${orig.slice(3)})(e,t,n)}`
    );

    const b6Pattern = /B6=\(e,t,n\)=>\{let r=aa\(e\)\.length;return Zn\(t,n\)\*r\}/;
    if (!b6Pattern.test(out)) {
      throw new Error("Could not find Excalidraw B6 block-height helper to patch");
    }
    out = out.replace(
      b6Pattern,
      `B6=(e,t,n)=>{const _md=globalThis.__EXCALIDRAW_MD__;if(_md?.enabled)return _md.measureBlockHeight(aa(e),t,n);let r=aa(e).length;return Zn(t,n)*r}`
    );

    const canvasDrawPattern = /for\(let U=0;U<s\.length;U\+\+\)n\.fillText\(s\[U\],d,U\*c\+l\);/;
    if (!canvasDrawPattern.test(out)) {
      throw new Error("Could not find Excalidraw Canvas text draw loop to patch");
    }
    out = out.replace(
      canvasDrawPattern,
      `const _md=globalThis.__EXCALIDRAW_MD__;if(_md?.enabled){_md.drawCanvasText(n,e,s,{fontFamilyStr:ea(e),lineHeightPx:c,baselineOffset:(fs,lh)=>Go(e.fontFamily,fs,lh),isDark:o.theme==="dark"})}else{for(let U=0;U<s.length;U++)n.fillText(s[U],d,U*c+l);}`
    );

    const cachePattern =
      /if\(!i\|\|a\|\|i\.theme!==r\.theme\|\|i\.boundTextElementVersion!==d\|\|i\.imageCrop!==c\|\|i\.containingFrameOpacity!==l\|\|ee\(e\)&&s&&e\.angle!==i\.angle\)\{let U=K1\(e,t,o,n,r\);return U\?\(Jo\.set\(e,U\),U\):null\}/;
    if (!cachePattern.test(out)) {
      throw new Error("Could not find Excalidraw Canvas element cache F1 to patch");
    }
    out = out.replace(
      cachePattern,
      `const _mdOn=Boolean(globalThis.__EXCALIDRAW_MD__?.enabled);const _cjkEp=globalThis.__EXCALIDRAW_CJK__?.epoch||0;if(!i||a||i.theme!==r.theme||i.mdEnabled!==_mdOn||i.cjkEpoch!==_cjkEp||i.boundTextElementVersion!==d||i.imageCrop!==c||i.containingFrameOpacity!==l||ee(e)&&s&&e.angle!==i.angle){let U=K1(e,t,o,n,r);return U?(U.mdEnabled=_mdOn,U.cjkEpoch=_cjkEp,Jo.set(e,U),U):null}`
    );

    const svgTextPattern =
      /for\(let B=0;B<w\.length;B\+\+\)\{let _=r\.ownerDocument\.createElementNS\(re,"text"\);_\.textContent=w\[B\],_\.setAttribute\("x",`\$\{S\}`\),_\.setAttribute\("y",`\$\{B\*I\+v\}`\),_\.setAttribute\("font-family",ea\(e\)\),_\.setAttribute\("font-size",`\$\{e\.fontSize\}px`\),_\.setAttribute\("fill",e\.strokeColor\),_\.setAttribute\("text-anchor",\$\),_\.setAttribute\("style","white-space: pre;"\),_\.setAttribute\("direction",D\),_\.setAttribute\("dominant-baseline","alphabetic"\),y\.appendChild\(_\)\}/;
    if (!svgTextPattern.test(out)) {
      throw new Error("Could not find Excalidraw SVG text export loop to patch");
    }
    out = out.replace(
      svgTextPattern,
      (orig) =>
        `const _md=globalThis.__EXCALIDRAW_MD__;if(_md?.enabled){_md.appendSvgText(r.ownerDocument,re,y,e,w,{fontFamilyStr:ea(e),lineHeightPx:I,baselineOffset:(fs,lh)=>Go(e.fontFamily,fs,lh),direction:D,isDark:Boolean(s.exportWithDarkMode)})}else{${orig}}`
    );

    // 6. Interactive Table Card hooks for PNG export (Canvas) and SVG export / board previews
    const canvasEmbedPattern =
      /case"rectangle":case"iframe":case"embeddable":case"diamond":case"ellipse":\{n\.lineJoin="round",n\.lineCap="round",t\.draw\(he\.get\(e\)\);break\}/;
    if (!canvasEmbedPattern.test(out)) {
      throw new Error("Could not find Excalidraw Canvas embeddable branch to patch");
    }
    out = out.replace(
      canvasEmbedPattern,
      `case"rectangle":case"iframe":case"embeddable":case"diamond":case"ellipse":{n.lineJoin="round",n.lineCap="round";const _hideTblOuter=e.type==="embeddable"&&e.customData?.type==="table"&&e.customData?.table?.outerBorder===false;if(!_hideTblOuter)t.draw(he.get(e));if(e.type==="embeddable"&&r?.isExporting&&e.customData?.type==="table"){globalThis.__EXCALIDRAW_TABLE__?.drawCanvasTable(n,e,o?.theme==="dark")}break}`
    );

    const svgEmbedPattern =
      /h\(w,e\);let S=Ii\(e\);wi\(S,t,n,g,o,S\.x\+d\.x-e\.x,S\.y\+d\.y-e\.y,s\);let v=jr\(n,y,qn\);for\(v\.setAttribute\("stroke-linecap","round"\),v\.setAttribute\("transform",`translate\(\$\{i\|\|0\} \$\{a\|\|0\}\) rotate\(\$\{E\} \$\{m\} \$\{b\}\)`\);v\.firstChild;\)v\.removeChild\(v\.firstChild\);let D=it\(Math\.min\(e\.width,e\.height\),e\),\$\=V2\(T2\(e\.link\|\|""\)\);if\(s\.renderEmbeddables===!1\|\|\$\?\.type==="document"\)\{let N=r\.ownerDocument\.createElementNS\(re,"a"\);/;
    if (!svgEmbedPattern.test(out)) {
      throw new Error("Could not find Excalidraw SVG embeddable branch to patch");
    }
    out = out.replace(
      svgEmbedPattern,
      (orig) =>
        orig
          .replace(
            `h(w,e);let S=Ii(e);wi(S,t,n,g,o,S.x+d.x-e.x,S.y+d.y-e.y,s);`,
            `(e.customData?.type==="table"&&e.customData?.table?.outerBorder===false?void 0:h(w,e));if(e.customData?.type!=="table"){let S=Ii(e);wi(S,t,n,g,o,S.x+d.x-e.x,S.y+d.y-e.y,s);}`
          )
          .replace(
            `if(s.renderEmbeddables===!1||$?.type==="document"){let N=r.ownerDocument.createElementNS(re,"a");`,
            `if(e.customData?.type==="table"&&globalThis.__EXCALIDRAW_TABLE__?.appendSvgTable){globalThis.__EXCALIDRAW_TABLE__.appendSvgTable(r.ownerDocument,re,v,e,Boolean(s.exportWithDarkMode));h(v,e);break}if(s.renderEmbeddables===!1||$?.type==="document"){let N=r.ownerDocument.createElementNS(re,"a");`
          )
    );

    const canvasPlaceholderPattern = /\{let x=Ii\(E\);Fn\(x,n,r,t,p,s,a\)\}/;
    if (!canvasPlaceholderPattern.test(out)) {
      throw new Error("Could not find Excalidraw Canvas embeddable placeholder to patch");
    }
    out = out.replace(
      canvasPlaceholderPattern,
      `{if(E.customData?.type!=="table"){let x=Ii(E);Fn(x,n,r,t,p,s,a)}}`
    );

    return out;
  };

  const syncFonts = () => {
    const srcFonts = path.resolve(
      __dirname,
      "node_modules/@excalidraw/excalidraw/dist/prod/fonts"
    );
    const customFontsDir = path.resolve(__dirname, "src/fonts");
    const destFonts = path.resolve(__dirname, "public/fonts");

    fs.mkdirSync(destFonts, { recursive: true });

    // Remove unused Xiaolai folder if present
    fs.rmSync(path.join(destFonts, "Xiaolai"), { recursive: true, force: true });

    // Copy Excalidraw's own fonts except Xiaolai
    if (fs.existsSync(srcFonts)) {
      for (const item of fs.readdirSync(srcFonts)) {
        if (item === "Xiaolai") continue;
        fs.cpSync(path.join(srcFonts, item), path.join(destFonts, item), {
          recursive: true,
          force: true,
        });
      }
    }

    // Copy LXGW WenKai Screen subsets
    const destLxgw = path.join(destFonts, "LXGWWenKai");
    fs.mkdirSync(destLxgw, { recursive: true });
    for (const { filename } of entries) {
      fs.copyFileSync(
        path.join(pkgDir, "files", filename),
        path.join(destLxgw, filename)
      );
    }

    // Copy self-hosted custom English Google Fonts
    const destCustom = path.join(destFonts, "Custom");
    fs.mkdirSync(destCustom, { recursive: true });
    if (fs.existsSync(customFontsDir)) {
      for (const file of fs.readdirSync(customFontsDir)) {
        if (!file.endsWith(".woff2")) continue;
        fs.copyFileSync(
          path.join(customFontsDir, file),
          path.join(destCustom, file)
        );
      }
    }

    // Generate preview-fonts.css so FontSettingsModal can preview Xiaolai (LXGW WenKai)
    // and all self-hosted Latin fonts on the Home page before Excalidraw mounts.
    const previewCssRules = [];
    for (const { filename, descriptors } of entries) {
      previewCssRules.push(
        `@font-face{font-family:"Xiaolai";src:url("/fonts/LXGWWenKai/${filename}") format("woff2");font-weight:400;font-style:normal;font-display:swap;unicode-range:${descriptors.unicodeRange};}`
      );
    }
    for (const f of CUSTOM_ENGLISH_FONTS) {
      for (const face of f.faces) {
        const publicUri = face.uri.replace(/^\.\//, "/");
        const range = face.descriptors?.unicodeRange
          ? `unicode-range:${face.descriptors.unicodeRange};`
          : "";
        previewCssRules.push(
          `@font-face{font-family:${JSON.stringify(f.family)};src:url("${publicUri}") format("woff2");font-weight:400;font-style:normal;font-display:swap;${range}}`
        );
      }
    }
    const builtinPreviewSpecs = [
      {
        family: "Excalifont",
        dir: "Excalifont",
        files: [
          {
            file: "Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2",
            range:
              "U+20-7e,U+a0-a3,U+a5-a6,U+a8-ab,U+ad-b1,U+b4,U+b6-b8,U+ba-ff,U+131,U+152-153,U+2bc,U+2c6,U+2da,U+2dc,U+304,U+308,U+2013-2014,U+2018-201a,U+201c-201e,U+2020,U+2022,U+2024-2026,U+2030,U+2039-203a,U+20ac,U+2122,U+2212",
          },
          {
            file: "Excalifont-Regular-be310b9bcd4f1a43f571c46df7809174.woff2",
            range: LATIN_EXT_RANGE,
          },
        ],
      },
      {
        family: "Nunito",
        dir: "Nunito",
        files: [
          {
            file: "Nunito-Regular-XRXI3I6Li01BKofiOc5wtlZ2di8HDIkhdTQ3j6zbXWjgeg.woff2",
            range: LATIN_RANGE,
          },
          {
            file: "Nunito-Regular-XRXI3I6Li01BKofiOc5wtlZ2di8HDIkhdTo3j6zbXWjgevT5.woff2",
            range: LATIN_EXT_RANGE,
          },
        ],
      },
      {
        family: "Comic Shanns",
        dir: "ComicShanns",
        files: [
          {
            file: "ComicShanns-Regular-279a7b317d12eb88de06167bd672b4b4.woff2",
            range: LATIN_RANGE,
          },
          {
            file: "ComicShanns-Regular-fcb0fc02dcbee4c9846b3e2508668039.woff2",
            range: LATIN_EXT_RANGE,
          },
        ],
      },
      {
        family: "Cascadia",
        dir: "Cascadia",
        files: [{ file: "CascadiaCode-Regular.woff2" }],
      },
      {
        family: "Virgil",
        dir: "Virgil",
        files: [{ file: "Virgil-Regular.woff2" }],
      },
      {
        family: "Lilita One",
        dir: "Lilita",
        files: [
          {
            file: "Lilita-Regular-i7dPIFZ9Zz-WBtRtedDbYEF8RXi4EwQ.woff2",
            range: LATIN_RANGE,
          },
          {
            file: "Lilita-Regular-i7dPIFZ9Zz-WBtRtedDbYE98RXi4EwSsbg.woff2",
            range: LATIN_EXT_RANGE,
          },
        ],
      },
      {
        family: "Liberation Sans",
        dir: "Liberation",
        files: [{ file: "LiberationSans-Regular.woff2" }],
      },
    ];
    for (const spec of builtinPreviewSpecs) {
      for (const item of spec.files) {
        const fullPath = path.join(destFonts, spec.dir, item.file);
        if (!fs.existsSync(fullPath)) continue;
        const range = item.range ? `unicode-range:${item.range};` : "";
        previewCssRules.push(
          `@font-face{font-family:${JSON.stringify(spec.family)};src:url("/fonts/${spec.dir}/${item.file}") format("woff2");font-weight:400;font-style:normal;font-display:swap;${range}}`
        );
      }
    }
    fs.writeFileSync(
      path.join(destFonts, "preview-fonts.css"),
      previewCssRules.join("\n") + "\n",
      "utf8"
    );

    // Copy self-hosted pdfjs-dist worker (.js for universal MIME safety), cmaps, standard_fonts, wasm & iccs
    const pdfjsRoot = path.resolve(__dirname, "node_modules/pdfjs-dist");
    const destPdfjs = path.resolve(__dirname, "public/pdfjs");
    fs.mkdirSync(destPdfjs, { recursive: true });
    const srcWorker = path.join(pdfjsRoot, "build/pdf.worker.min.mjs");
    const dstWorker = path.join(destPdfjs, "pdf.worker.min.js");
    if (fs.existsSync(srcWorker)) {
      fs.copyFileSync(srcWorker, dstWorker);
    }
    for (const sub of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
      const srcDir = path.join(pdfjsRoot, sub);
      const dstDir = path.join(destPdfjs, sub);
      if (fs.existsSync(srcDir) && !fs.existsSync(dstDir)) {
        fs.cpSync(srcDir, dstDir, { recursive: true, force: true });
      }
    }
  };

  return {
    name: "excalidraw-custom-fonts",
    config() {
      return {
        optimizeDeps: {
          esbuildOptions: {
            plugins: [
              {
                name: "esbuild-excalidraw-custom-fonts",
                setup(build) {
                  build.onLoad(
                    {
                      filter:
                        /@excalidraw[/\\]excalidraw[/\\]dist[/\\]prod[/\\].*\.js$/,
                    },
                    async (args) => {
                      const raw = await fs.promises.readFile(args.path, "utf8");
                      const patched = patchCode(raw);
                      if (!patched) return null;
                      return { contents: patched, loader: "js" };
                    }
                  );
                },
              },
            ],
          },
        },
      };
    },
    configResolved() {
      syncFonts();
    },
    transform(code, id) {
      if (!id.includes("@excalidraw/excalidraw/dist/prod/")) return null;
      const patched = patchCode(code);
      if (!patched) return null;
      return { code: patched, map: null };
    },
  };
}

export default defineConfig({
  plugins: [excalidrawCustomFontsPlugin(), react(), cloudflare()],
});
