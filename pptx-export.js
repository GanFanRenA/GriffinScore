/* pptx-export.js — dependency-free PPTX builder.
 *
 * Builds a minimal, valid Office Open XML (.pptx) package by hand and packs it
 * into a ZIP archive using only browser built-ins (TextEncoder, Blob,
 * CompressionStream). No third-party library and no CDN.
 *
 * Every piece below has a single responsibility (no god object):
 *   - crc32 / ZipWriter   : ZIP container (bytes in → .pptx blob out)
 *   - xml utils           : XML escaping
 *   - ooxml parts         : one function per fixed package part
 *   - slide builders      : cover, score table (auto-paginated) and winning-house stamp
 *   - PptxExport          : thin orchestrator (data → blob / download)
 */
(function (global) {
  "use strict";

  /* ------------------------------------------------------------------ *
   * 1. ZIP container
   * ------------------------------------------------------------------ */

  // Standard CRC-32 (IEEE 802.3) lookup table.
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  const encoder = new TextEncoder();

  // Raw DEFLATE (no zlib header) — exactly what ZIP method 8 expects.
  async function deflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // Minimal ZIP writer. Falls back to STORE when CompressionStream is missing.
  class ZipWriter {
    constructor() {
      this.entries = [];
    }

    add(name, content) {
      this.entries.push({
        name,
        bytes: typeof content === "string" ? encoder.encode(content) : content,
      });
    }

    async generateBlob() {
      const canDeflate = typeof CompressionStream === "function";
      const chunks = [];
      const central = [];
      let offset = 0;

      // DOS date = 1980-01-01, time = 00:00 (valid fixed timestamp).
      const DOS_DATE = 0x21;
      const DOS_TIME = 0;

      for (const entry of this.entries) {
        const nameBytes = encoder.encode(entry.name);
        const crc = crc32(entry.bytes);
        let data = entry.bytes;
        let method = 0; // STORE

        if (canDeflate && data.length > 1) {
          const compressed = await deflateRaw(data);
          if (compressed.length < data.length) {
            data = compressed;
            method = 8; // DEFLATE
          }
        }

        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034b50, true); // local file header signature
        local.setUint16(4, 20, true); // version needed
        local.setUint16(6, 0x0800, true); // flags: UTF-8 names
        local.setUint16(8, method, true);
        local.setUint16(10, DOS_TIME, true);
        local.setUint16(12, DOS_DATE, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, data.length, true); // compressed size
        local.setUint32(22, entry.bytes.length, true); // uncompressed size
        local.setUint16(26, nameBytes.length, true);
        local.setUint16(28, 0, true); // extra length

        chunks.push(new Uint8Array(local.buffer), nameBytes, data);
        central.push({
          nameBytes,
          crc,
          method,
          compSize: data.length,
          size: entry.bytes.length,
          offset,
        });
        offset += 30 + nameBytes.length + data.length;
      }

      const centralStart = offset;

      for (const c of central) {
        const cd = new DataView(new ArrayBuffer(46));
        cd.setUint32(0, 0x02014b50, true); // central directory signature
        cd.setUint16(4, 20, true); // version made by
        cd.setUint16(6, 20, true); // version needed
        cd.setUint16(8, 0x0800, true);
        cd.setUint16(10, c.method, true);
        cd.setUint16(12, DOS_TIME, true);
        cd.setUint16(14, DOS_DATE, true);
        cd.setUint32(16, c.crc, true);
        cd.setUint32(20, c.compSize, true);
        cd.setUint32(24, c.size, true);
        cd.setUint16(28, c.nameBytes.length, true);
        cd.setUint16(30, 0, true); // extra length
        cd.setUint16(32, 0, true); // comment length
        cd.setUint16(34, 0, true); // disk number start
        cd.setUint16(36, 0, true); // internal attrs
        cd.setUint32(38, 0, true); // external attrs
        cd.setUint32(42, c.offset, true);

        chunks.push(new Uint8Array(cd.buffer), c.nameBytes);
        offset += 46 + c.nameBytes.length;
      }

      const end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true); // end of central directory signature
      end.setUint16(4, 0, true);
      end.setUint16(6, 0, true);
      end.setUint16(8, central.length, true);
      end.setUint16(10, central.length, true);
      end.setUint32(12, offset - centralStart, true); // size of central directory
      end.setUint32(16, centralStart, true); // offset of central directory
      end.setUint16(20, 0, true);

      chunks.push(new Uint8Array(end.buffer));

      return new Blob(chunks, {
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * 2. XML utilities
   * ------------------------------------------------------------------ */

  const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const NS_A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
  const NS_R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const NS_P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const NS_REL = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';

  function escapeXml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function stripHex(color) {
    return String(color || "").replace("#", "").toUpperCase();
  }

  /* ------------------------------------------------------------------ *
   * 3. Geometry / layout defaults (all lengths in EMU, 914400 per inch)
   * ------------------------------------------------------------------ */

  const DEFAULT_LAYOUT = {
    slideW: 12192000, // 16:9 (13.333in)
    slideH: 6858000, // 7.5in
    margin: 457200, // 0.5in
    labelW: 2743200, // 3.0in
    rowH: 365760, // 0.4in
    maxTableRowH: 1051560, // 1.15in — upper bound for a score table row
    minTableFontPt: 12, // score rows split onto a new slide below this size
    rowFontRatio: 0.55, // row height (pt) * this ratio = table font size (pt)
    titleY: 274320, // 0.3in
    titleH: 640080, // 0.7in
    subtitleY: 960120, // 1.05in
    subtitleH: 347472, // 0.38in
    tableY: 1371600, // 1.5in
    borderPt: 0.75,
    font: "Arial",
    titleSizePt: 32,
    subtitleSizePt: 14,
  };

  const EMU_PER_INCH = 914400;
  function inch(value) {
    return Math.round(value * EMU_PER_INCH);
  }

  // Cover and winner slides intentionally mirror the dark, decorative look of
  // the Week 14 reference deck. Every value can be overridden by the caller.
  const DEFAULT_THEME = {
    cover: {
      title: "Who Will Win?",
      background: "334859",
      titleColor: "FFFFFF",
      accent: "DABF8A",
      divider: "D8DEE9",
      fireworkColors: ["7C83D6", "C26A9C", "6EA8D8"],
    },
    winner: {
      title: "WINNING HOUSE",
      background: "23212A",
      accent: "DABF8A",
      muted: "A8A29E",
    },
  };

  /* ------------------------------------------------------------------ *
   * 4. Fixed package parts (one function per part)
   * ------------------------------------------------------------------ */

  function contentTypesXml(slideCount, mediaParts) {
    const slideOverrides = [];
    for (let i = 1; i <= slideCount; i++) {
      slideOverrides.push(
        '<Override PartName="/ppt/slides/slide' +
          i +
          '.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
      );
    }

    const mediaByExtension = new Map();
    (mediaParts || []).forEach((part) => {
      mediaByExtension.set(part.extension, part.contentType);
    });
    const mediaDefaults = Array.from(mediaByExtension.entries())
      .map(
        ([extension, contentType]) =>
          '<Default Extension="' +
          escapeXml(extension) +
          '" ContentType="' +
          escapeXml(contentType) +
          '"/>'
      )
      .join("");

    return (
      XML_DECL +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      mediaDefaults +
      '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
      slideOverrides.join("") +
      '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
      '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
      '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
      "</Types>"
    );
  }

  function rootRelsXml() {
    return (
      XML_DECL +
      '<Relationships ' +
      NS_REL +
      ">" +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
      "</Relationships>"
    );
  }

  function presentationXml(slideW, slideH, slideCount) {
    const slideIds = [];
    for (let i = 0; i < slideCount; i++) {
      slideIds.push('<p:sldId id="' + (256 + i) + '" r:id="rId' + (i + 2) + '"/>');
    }
    return (
      XML_DECL +
      "<p:presentation " +
      NS_A +
      " " +
      NS_R +
      " " +
      NS_P +
      ">" +
      '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
      "<p:sldIdLst>" +
      slideIds.join("") +
      "</p:sldIdLst>" +
      '<p:sldSz cx="' +
      slideW +
      '" cy="' +
      slideH +
      '"/>' +
      '<p:notesSz cx="6858000" cy="9144000"/>' +
      "</p:presentation>"
    );
  }

  function presentationRelsXml(slideCount) {
    const slideRels = [];
    for (let i = 0; i < slideCount; i++) {
      slideRels.push(
        '<Relationship Id="rId' +
          (i + 2) +
          '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide' +
          (i + 1) +
          '.xml"/>'
      );
    }
    return (
      XML_DECL +
      '<Relationships ' +
      NS_REL +
      ">" +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>' +
      slideRels.join("") +
      "</Relationships>"
    );
  }

  function slideRelsXml(images) {
    const imageRels = (images || []).map(
      (image) =>
        '<Relationship Id="' +
        image.relId +
        '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/' +
        escapeXml(image.media.name) +
        '"/>'
    );
    return (
      XML_DECL +
      '<Relationships ' +
      NS_REL +
      ">" +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
      imageRels.join("") +
      "</Relationships>"
    );
  }

  function slideMasterXml() {
    return (
      XML_DECL +
      "<p:sldMaster " +
      NS_A +
      " " +
      NS_R +
      " " +
      NS_P +
      ">" +
      "<p:cSld>" +
      "<p:bg><p:bgPr><a:solidFill><a:schemeClr val=\"bg1\"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>" +
      "<p:spTree>" +
      "<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>" +
      "<p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr>" +
      "</p:spTree>" +
      "</p:cSld>" +
      '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
      '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
      "</p:sldMaster>"
    );
  }

  function slideMasterRelsXml() {
    return (
      XML_DECL +
      '<Relationships ' +
      NS_REL +
      ">" +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>' +
      "</Relationships>"
    );
  }

  function slideLayoutXml() {
    return (
      XML_DECL +
      "<p:sldLayout " +
      NS_A +
      " " +
      NS_R +
      " " +
      NS_P +
      ' type="blank" preserve="1">' +
      '<p:cSld name="Blank">' +
      "<p:spTree>" +
      "<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>" +
      "<p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr>" +
      "</p:spTree>" +
      "</p:cSld>" +
      "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>" +
      "</p:sldLayout>"
    );
  }

  function slideLayoutRelsXml() {
    return (
      XML_DECL +
      '<Relationships ' +
      NS_REL +
      ">" +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
      "</Relationships>"
    );
  }

  function themeXml() {
    return (
      XML_DECL +
      '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">' +
      "<a:themeElements>" +
      '<a:clrScheme name="Office">' +
      '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>' +
      '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
      '<a:dk2><a:srgbClr val="1F497D"/></a:dk2>' +
      '<a:lt2><a:srgbClr val="EEECE1"/></a:lt2>' +
      '<a:accent1><a:srgbClr val="4F81BD"/></a:accent1>' +
      '<a:accent2><a:srgbClr val="C0504D"/></a:accent2>' +
      '<a:accent3><a:srgbClr val="9BBB59"/></a:accent3>' +
      '<a:accent4><a:srgbClr val="8064A2"/></a:accent4>' +
      '<a:accent5><a:srgbClr val="4BACC6"/></a:accent5>' +
      '<a:accent6><a:srgbClr val="F79646"/></a:accent6>' +
      '<a:hlink><a:srgbClr val="0000FF"/></a:hlink>' +
      '<a:folHlink><a:srgbClr val="800080"/></a:folHlink>' +
      "</a:clrScheme>" +
      '<a:fontScheme name="Office">' +
      "<a:majorFont>" +
      '<a:latin typeface="Calibri Light"/>' +
      '<a:ea typeface=""/>' +
      '<a:cs typeface=""/>' +
      "</a:majorFont>" +
      "<a:minorFont>" +
      '<a:latin typeface="Calibri"/>' +
      '<a:ea typeface=""/>' +
      '<a:cs typeface=""/>' +
      "</a:minorFont>" +
      "</a:fontScheme>" +
      '<a:fmtScheme name="Office">' +
      "<a:fillStyleLst>" +
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
      "</a:fillStyleLst>" +
      "<a:lnStyleLst>" +
      '<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>' +
      '<a:ln w="25400" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>' +
      '<a:ln w="38100" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>' +
      "</a:lnStyleLst>" +
      "<a:effectStyleLst>" +
      "<a:effectStyle><a:effectLst/></a:effectStyle>" +
      "<a:effectStyle><a:effectLst/></a:effectStyle>" +
      "<a:effectStyle><a:effectLst/></a:effectStyle>" +
      "</a:effectStyleLst>" +
      "<a:bgFillStyleLst>" +
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
      '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
      "</a:bgFillStyleLst>" +
      "</a:fmtScheme>" +
      "</a:themeElements>" +
      "</a:theme>"
    );
  }

  /* ------------------------------------------------------------------ *
   * 5. DrawingML building blocks
   * ------------------------------------------------------------------ */

  function run(text, opts) {
    const o = opts || {};
    const attrs = ['lang="en-US"', 'sz="' + Math.round((o.size || 14) * 100) + '"'];
    if (o.bold) attrs.push('b="1"');
    if (o.charSpacingPt) attrs.push('spc="' + Math.round(o.charSpacingPt * 100) + '"');
    const color = stripHex(o.color) || "000000";
    const typeface = escapeXml(o.font || DEFAULT_LAYOUT.font);
    return (
      "<a:r><a:rPr " +
      attrs.join(" ") +
      ">" +
      '<a:solidFill><a:srgbClr val="' +
      color +
      '"/></a:solidFill>' +
      '<a:latin typeface="' +
      typeface +
      '"/>' +
      "</a:rPr>" +
      "<a:t>" +
      escapeXml(text) +
      "</a:t></a:r>"
    );
  }

  function paragraph(runsXml, align) {
    const pPr = align && align !== "l" ? '<a:pPr algn="' + align + '"/>' : "";
    return "<a:p>" + pPr + runsXml + "</a:p>";
  }

  function colorXml(color, alpha) {
    const value = stripHex(color);
    if (!value) return "";
    const alphaXml = alpha == null ? "" : '<a:alpha val="' + Math.round(alpha) + '"/>';
    return '<a:srgbClr val="' + value + '">' + alphaXml + "</a:srgbClr>";
  }

  function solidFillXml(color, alpha) {
    return "<a:solidFill>" + colorXml(color, alpha) + "</a:solidFill>";
  }

  function outlineXml(color, widthPt, alpha) {
    if (!color) return "<a:ln><a:noFill/></a:ln>";
    return (
      '<a:ln w="' +
      Math.round((widthPt || 1) * 12700) +
      '" cap="flat" cmpd="sng" algn="ctr">' +
      solidFillXml(color, alpha) +
      '<a:prstDash val="solid"/></a:ln>'
    );
  }

  function textBodyXml(text, opts) {
    const o = opts || {};
    const anchor = o.anchor || "t";
    const align = o.align || "l";
    const paragraphXml =
      text == null || text === "" ? "<a:p/>" : paragraph(run(text, o), align);
    return (
      "<p:txBody>" +
      '<a:bodyPr wrap="square" rtlCol="0" anchor="' +
      anchor +
      '"/>' +
      "<a:lstStyle/>" +
      paragraphXml +
      "</p:txBody>"
    );
  }

  function shapeXml(id, name, geometry, x, y, cx, cy, opts) {
    const o = opts || {};
    const fill = o.fill ? solidFillXml(o.fill, o.fillAlpha) : "<a:noFill/>";
    const line = o.lineColor ? outlineXml(o.lineColor, o.lineWidthPt, o.lineAlpha) : "<a:ln><a:noFill/></a:ln>";
    const rot = o.rot ? ' rot="' + Math.round(o.rot) + '"' : "";
    const adjust =
      o.adjust == null
        ? "<a:avLst/>"
        : '<a:avLst><a:gd name="adj" fmla="val ' + Math.round(o.adjust) + '"/></a:avLst>';
    const shadow = o.shadow
      ? '<a:effectLst><a:outerShdw blurRad="' +
        inch(0.18) +
        '" dist="' +
        inch(0.05) +
        '" dir="5400000" algn="tl" rotWithShape="0">' +
        '<a:srgbClr val="0F172A"><a:alpha val="' +
        Math.round(o.shadowAlpha == null ? 14000 : o.shadowAlpha) +
        '"/></a:srgbClr></a:outerShdw></a:effectLst>'
      : "";
    return (
      "<p:sp>" +
      '<p:nvSpPr><p:cNvPr id="' +
      id +
      '" name="' +
      escapeXml(name || "") +
      '"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>' +
      "<p:spPr>" +
      '<a:xfrm' +
      rot +
      '><a:off x="' +
      x +
      '" y="' +
      y +
      '"/><a:ext cx="' +
      cx +
      '" cy="' +
      cy +
      '"/></a:xfrm>' +
      '<a:prstGeom prst="' +
      escapeXml(geometry || "rect") +
      '">' +
      adjust +
      "</a:prstGeom>" +
      fill +
      line +
      shadow +
      "</p:spPr>" +
      textBodyXml(o.text, o) +
      "</p:sp>"
    );
  }

  function textShape(id, x, y, cx, cy, text, opts) {
    const o = opts || {};
    return shapeXml(id, o.name || "", o.prst || "rect", x, y, cx, cy, Object.assign({}, o, { text }));
  }

  function pictureXml(id, relId, name, x, y, cx, cy, opts) {
    const o = opts || {};
    const line = o.lineColor ? outlineXml(o.lineColor, o.lineWidthPt, o.lineAlpha) : "";
    return (
      "<p:pic>" +
      "<p:nvPicPr>" +
      '<p:cNvPr id="' +
      id +
      '" name="' +
      escapeXml(name || "") +
      '"/>' +
      '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>' +
      "<p:nvPr/>" +
      "</p:nvPicPr>" +
      '<p:blipFill><a:blip r:embed="' +
      relId +
      '"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>' +
      "<p:spPr>" +
      '<a:xfrm><a:off x="' +
      x +
      '" y="' +
      y +
      '"/><a:ext cx="' +
      cx +
      '" cy="' +
      cy +
      '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
      line +
      "</p:spPr>" +
      "</p:pic>"
    );
  }

  function fitContained(image, x, y, maxW, maxH) {
    const width = Number(image && image.width);
    const height = Number(image && image.height);
    if (!width || !height) throw new Error("PptxExport: image dimensions are required.");
    const scale = Math.min(maxW / width, maxH / height);
    const cx = Math.round(width * scale);
    const cy = Math.round(height * scale);
    return {
      x: x + Math.round((maxW - cx) / 2),
      y: y + Math.round((maxH - cy) / 2),
      cx,
      cy,
    };
  }

  function cellXml(text, opts) {
    const o = opts || {};
    const anchor = o.valign === "mid" ? "ctr" : o.valign === "bot" ? "b" : "t";
    const align = o.align || "ctr";
    const fill = stripHex(o.fill) || "FFFFFF";
    const border = stripHex(o.border) || "D1D5DB";
    const borderW = Math.round((o.borderPt || DEFAULT_LAYOUT.borderPt) * 12700); // 12700 EMU per point

    const line = (tag) =>
      '<a:' +
      tag +
      ' w="' +
      borderW +
      '" cap="flat" cmpd="sng" algn="ctr">' +
      '<a:solidFill><a:srgbClr val="' +
      border +
      '"/></a:solidFill>' +
      "</a:" +
      tag +
      ">";

    return (
      "<a:tc>" +
      "<a:txBody>" +
      '<a:bodyPr anchor="' +
      anchor +
      '"/>' +
      "<a:lstStyle/>" +
      paragraph(run(text, o), align) +
      "</a:txBody>" +
      "<a:tcPr anchor=\"" +
      anchor +
      '">' +
      '<a:solidFill><a:srgbClr val="' +
      fill +
      '"/></a:solidFill>' +
      line("lnL") +
      line("lnR") +
      line("lnT") +
      line("lnB") +
      "</a:tcPr>" +
      "</a:tc>"
    );
  }

  function tableXml(id, x, y, cx, colW, rowH, borderPt, font, data, colors) {
    const grid = colW.map((w) => '<a:gridCol w="' + w + '"/>').join("");
    const rows = [];
    const cellBase = { borderPt, font, border: colors.border };
    // Winning house column(s): 0-based house index, matching the web highlight.
    const winners = data.highlightCols || [];
    const isWinner = (ci) => ci > 0 && winners.indexOf(ci - 1) !== -1;

    // Header row.
    const headerCells = [""]
      .concat(data.headers)
      .map((h, ci) =>
        cellXml(h, {
          ...cellBase,
          size: data.fontSize,
          fill: ci === 0 ? colors.cornerFill : colors.houseColors[h] || colors.headerBackground,
          color: colors.headerText,
          bold: true,
          align: "ctr",
          valign: "mid",
        })
      );
    rows.push('<a:tr h="' + rowH + '">' + headerCells.join("") + "</a:tr>");

    // Body rows.
    (data.rows || []).forEach((r, rowIndex) => {
      const boldSet = r.bold || [];
      const baseFill = rowIndex % 2 === 1 ? colors.rowAltFill : colors.cellFill;
      const cells = [r.label].concat(r.values || []).map((v, ci) =>
        cellXml(v, {
          ...cellBase,
          size: data.fontSize,
          fill: isWinner(ci) ? colors.highlightFill : baseFill,
          color: colors.bodyText,
          bold: ci > 0 && boldSet.indexOf(ci - 1) !== -1,
          align: ci === 0 ? "l" : "ctr",
          valign: "mid",
        })
      );
      rows.push('<a:tr h="' + rowH + '">' + cells.join("") + "</a:tr>");
    });

    // Total row.
    if (data.showTotal && data.totals && data.totals.length) {
      const cells = ["total score"].concat(data.totals).map((v, ci) =>
        cellXml(v, {
          ...cellBase,
          size: data.fontSize,
          fill: isWinner(ci) ? colors.highlightTotalFill : colors.totalFill,
          color: colors.bodyText,
          bold: true,
          align: ci === 0 ? "l" : "ctr",
          valign: "mid",
        })
      );
      rows.push('<a:tr h="' + rowH + '">' + cells.join("") + "</a:tr>");
    }

    return (
      "<p:graphicFrame>" +
      "<p:nvGraphicFramePr>" +
      '<p:cNvPr id="' +
      id +
      '" name="Table 1"/>' +
      '<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>' +
      "<p:nvPr/>" +
      "</p:nvGraphicFramePr>" +
      '<p:xfrm><a:off x="' +
      x +
      '" y="' +
      y +
      '"/><a:ext cx="' +
      cx +
      '" cy="' +
      rowH * rows.length +
      '"/></p:xfrm>' +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">' +
      "<a:tbl>" +
      '<a:tblPr firstRow="0" bandRow="0">' +
      "<a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId>" +
      "</a:tblPr>" +
      "<a:tblGrid>" +
      grid +
      "</a:tblGrid>" +
      rows.join("") +
      "</a:tbl>" +
      "</a:graphicData></a:graphic>" +
      "</p:graphicFrame>"
    );
  }

  function backgroundXml(background) {
    if (!background) return "";
    if (typeof background === "string") {
      return "<p:bg><p:bgPr>" + solidFillXml(background) + "<a:effectLst/></p:bgPr></p:bg>";
    }
    const stops = Array.isArray(background.colors)
      ? background.colors.map((color) => stripHex(color)).filter(Boolean)
      : [];
    if (!stops.length) return "";
    const gsLst = stops
      .map((color, index) => {
        const position = stops.length === 1 ? 0 : Math.round((index * 100000) / (stops.length - 1));
        return '<a:gs pos="' + position + '">' + colorXml(color) + "</a:gs>";
      })
      .join("");
    const angle = background.angle == null ? 5400000 : Math.round(background.angle);
    return (
      "<p:bg><p:bgPr>" +
      '<a:gradFill rotWithShape="1"><a:gsLst>' +
      gsLst +
      "</a:gsLst>" +
      '<a:lin ang="' +
      angle +
      '" scaled="1"/></a:gradFill>' +
      "<a:effectLst/></p:bgPr></p:bg>"
    );
  }

  function slideDocumentXml(shapes, options) {
    const o = options || {};
    const slideW = o.slideW;
    const slideH = o.slideH;
    const background = backgroundXml(o.background);
    return (
      XML_DECL +
      "<p:sld " +
      NS_A +
      " " +
      NS_R +
      " " +
      NS_P +
      ">" +
      "<p:cSld>" +
      background +
      "<p:spTree>" +
      '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
      "<p:grpSpPr><a:xfrm>" +
      '<a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
      '<a:chOff x="0" y="0"/><a:chExt cx="' +
      slideW +
      '" cy="' +
      slideH +
      '"/>' +
      "</a:xfrm></p:grpSpPr>" +
      shapes.join("") +
      "</p:spTree>" +
      "</p:cSld>" +
      "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>" +
      "</p:sld>"
    );
  }

  // The score slide geometry depends only on the layout and the title/subtitle
  // presence, so every continuation page shares the same card and table area.
  function scorePageGeometry(data, layout) {
    const cardX = inch(0.55);
    const cardY = data.subtitle
      ? layout.subtitleY + layout.subtitleH + inch(0.22)
      : data.title
        ? layout.titleY + layout.titleH + inch(0.22)
        : inch(0.5);
    const cardW = layout.slideW - 2 * cardX;
    const cardH = layout.slideH - inch(0.32) - cardY;
    const cardPad = inch(0.22);
    return {
      cardX,
      cardY,
      cardW,
      cardH,
      cardPad,
      tableX: cardX + cardPad,
      tableW: cardW - 2 * cardPad,
      tableAreaTop: cardY + cardPad,
      tableAreaH: cardH - 2 * cardPad,
    };
  }

  function rowHeightForFont(fontPt, layout) {
    return Math.ceil((fontPt / layout.rowFontRatio) * 12700);
  }

  function fontForRowHeight(rowH, layout) {
    return Math.floor((rowH / 12700) * layout.rowFontRatio);
  }

  function tableFontSize(rowH, layout, desiredFontPt) {
    return Math.min(desiredFontPt, Math.max(10, fontForRowHeight(rowH, layout)));
  }

  function hasTotalRow(data) {
    return Boolean(data.showTotal && data.totals && data.totals.length);
  }

  // Splits score rows across slides whenever one page would have to shrink the
  // table font below layout.minTableFontPt. Returns an array of row arrays; a
  // single entry means "everything fits on one slide".
  function paginateScoreRows(data, layout, tableAreaH) {
    const rows = data.rows || [];
    const desiredFontPt = data.fontSize || layout.subtitleSizePt;
    const minFontPt = Math.min(layout.minTableFontPt, desiredFontPt);
    const minRowH = rowHeightForFont(minFontPt, layout);
    const rowsPerPage = Math.floor(tableAreaH / minRowH);
    const nonLastCapacity = rowsPerPage - 1; // header row
    const lastCapacity = nonLastCapacity - (hasTotalRow(data) ? 1 : 0);

    if (lastCapacity < 1 || rows.length <= lastCapacity) return [rows];

    let pageCount = 1;
    while ((pageCount - 1) * nonLastCapacity + lastCapacity < rows.length) pageCount++;

    // Distribute rows evenly so no continuation page is left with a single row.
    const pages = [];
    const base = Math.floor(rows.length / pageCount);
    const extra = rows.length % pageCount;
    let cursor = 0;
    for (let page = 0; page < pageCount; page++) {
      const size = base + (page < extra ? 1 : 0);
      pages.push(rows.slice(cursor, cursor + size));
      cursor += size;
    }
    return pages;
  }

  function scoreSlideXml(data, colors, layout, page) {
    const p = page || { rows: data.rows || [] };
    const geometry = p.geometry || scorePageGeometry(data, layout);
    const slideW = layout.slideW;
    const slideH = layout.slideH;
    const headers = data.headers;
    const rows = p.rows || [];
    const showTotal = p.showTotal == null ? hasTotalRow(data) : p.showTotal;
    const rowH =
      p.rowH == null
        ? Math.min(
            layout.maxTableRowH,
            Math.floor(
              geometry.tableAreaH /
                (1 + rows.length + (showTotal && hasTotalRow(data) ? 1 : 0))
            )
          )
        : p.rowH;
    const fontSize =
      p.fontSize == null
        ? tableFontSize(rowH, layout, data.fontSize || layout.subtitleSizePt)
        : p.fontSize;

    const shapes = [];
    shapes.push(
      shapeXml(2, "Scorecard", "roundRect", geometry.cardX, geometry.cardY, geometry.cardW, geometry.cardH, {
        fill: colors.cardFill,
        lineColor: colors.cardBorder,
        lineWidthPt: 1,
        shadow: true,
        adjust: 5000,
      })
    );

    if (data.title) {
      shapes.push(
        textShape(3, 0, layout.titleY, slideW, layout.titleH, data.title, {
          name: "Score title",
          size: layout.titleSizePt,
          bold: true,
          color: colors.title,
          align: "ctr",
          anchor: "ctr",
          font: layout.font,
        })
      );
    }

    if (data.subtitle) {
      const pillW = Math.max(inch(1.45), inch(0.105 * String(data.subtitle).length + 0.62));
      const pillX = Math.round((slideW - pillW) / 2);
      shapes.push(
        textShape(4, pillX, layout.subtitleY, pillW, layout.subtitleH, data.subtitle, {
          name: "Score week",
          prst: "roundRect",
          size: layout.subtitleSizePt,
          bold: true,
          color: colors.subtitleText,
          align: "ctr",
          anchor: "ctr",
          font: layout.font,
          fill: colors.subtitleFill,
          adjust: 50000,
        })
      );
    }

    const rowCount = 1 + rows.length + (showTotal && hasTotalRow(data) ? 1 : 0);
    const tableH = rowH * rowCount;
    const tableY = geometry.tableAreaTop + Math.round((geometry.tableAreaH - tableH) / 2);
    const tableData = Object.assign({}, data, {
      rows,
      showTotal: showTotal && hasTotalRow(data),
      fontSize,
    });

    const labelW = Math.min(layout.labelW, Math.round(geometry.tableW * 0.32));
    const houseW = Math.round((geometry.tableW - labelW) / headers.length);
    const colW = [labelW].concat(headers.map(() => houseW));

    shapes.push(
      tableXml(
        5,
        geometry.tableX,
        tableY,
        geometry.tableW,
        colW,
        rowH,
        layout.borderPt,
        layout.font,
        tableData,
        colors
      )
    );

    return slideDocumentXml(shapes, {
      slideW,
      slideH,
      background: {
        colors: [colors.pageBackground, colors.pageBackgroundEnd],
        angle: 5400000,
      },
    });
  }

  // One or more score slides: continuation pages repeat title, week label and
  // table header; the total row belongs to the last page only.
  function scoreSlidesXml(data, colors, layout) {
    const geometry = scorePageGeometry(data, layout);
    const pages = paginateScoreRows(data, layout, geometry.tableAreaH);
    const hasTotal = hasTotalRow(data);
    const pageRowCounts = pages.map(
      (rows, index) => 1 + rows.length + (index === pages.length - 1 && hasTotal ? 1 : 0)
    );
    // A shared row height keeps every page visually consistent.
    const rowH = Math.min(
      layout.maxTableRowH,
      Math.floor(geometry.tableAreaH / Math.max.apply(null, pageRowCounts))
    );
    const fontSize = tableFontSize(rowH, layout, data.fontSize || layout.subtitleSizePt);

    return pages.map((rows, index) =>
      scoreSlideXml(data, colors, layout, {
        geometry,
        rows,
        rowH,
        fontSize,
        showTotal: index === pages.length - 1 && hasTotal,
      })
    );
  }

  function addLineShape(shapes, nextId, x1, y1, x2, y2, opts) {
    const o = opts || {};
    shapes.push(
      shapeXml(
        nextId(),
        o.name || "Line",
        "line",
        Math.min(x1, x2),
        Math.min(y1, y2),
        Math.abs(x2 - x1),
        Math.abs(y2 - y1),
        o
      )
    );
  }

  function addRingBurst(shapes, nextId, cx, cy, radii, colors) {
    radii.forEach((radius, index) => {
      shapes.push(
        shapeXml(
          nextId(),
          "Firework ring " + (index + 1),
          "ellipse",
          cx - radius,
          cy - radius,
          radius * 2,
          radius * 2,
          {
            lineColor: colors[index % colors.length],
            lineWidthPt: index % 2 === 0 ? 1 : 0.75,
            lineAlpha: 42000,
          }
        )
      );
    });
  }

  function coverSlideXml(houses, theme, layout) {
    const slideW = layout.slideW;
    const slideH = layout.slideH;
    const margin = layout.margin;
    const cover = theme.cover;
    const shapes = [];
    let shapeId = 2;
    const nextId = () => shapeId++;

    const titleTop = inch(0.3);
    const titleHeight = inch(0.76);
    const accentY = inch(1.15);
    const gridTop = inch(1.42);
    const gridBottom = slideH - inch(0.34);
    const gridLeft = margin;
    const gridWidth = slideW - margin * 2;
    const gridHeight = gridBottom - gridTop;

    // Translucent "bunting" blocks and firework arcs echo the Week 14 cover.
    const burstColors = cover.fireworkColors;
    const blocks = [
      { x: -0.45, y: -1.7, w: 2.5, h: 2.5, color: burstColors[0], alpha: 18000 },
      { x: 3.0, y: -1.9, w: 2.1, h: 2.2, color: burstColors[2 % burstColors.length], alpha: 15000 },
      { x: 10.8, y: -1.8, w: 2.7, h: 2.3, color: burstColors[1 % burstColors.length], alpha: 15000 },
    ];
    blocks.forEach((block, index) => {
      shapes.push(
        shapeXml(
          nextId(),
          "Cover block " + (index + 1),
          "rect",
          inch(block.x),
          inch(block.y),
          inch(block.w),
          inch(block.h),
          { fill: block.color, fillAlpha: block.alpha }
        )
      );
    });
    addRingBurst(
      shapes,
      nextId,
      inch(-0.9),
      inch(-0.9),
      [inch(1.6), inch(2.3), inch(3.0), inch(3.7)],
      cover.fireworkColors
    );
    addRingBurst(
      shapes,
      nextId,
      inch(14.2),
      inch(-1.0),
      [inch(1.4), inch(2.1), inch(2.8), inch(3.5)],
      cover.fireworkColors.slice().reverse()
    );

    if (cover.title) {
      shapes.push(
        textShape(nextId(), 0, titleTop, slideW, titleHeight, cover.title, {
          name: "Cover title",
          size: 36,
          bold: true,
          color: cover.titleColor,
          align: "ctr",
          anchor: "ctr",
          font: layout.font,
        })
      );
    }

    // Gold rule with a centred diamond under the title.
    const centerX = slideW / 2;
    addLineShape(shapes, nextId, centerX - inch(1.05), accentY, centerX - inch(0.14), accentY, {
      name: "Cover accent rule left",
      lineColor: cover.accent,
      lineWidthPt: 1.25,
    });
    addLineShape(shapes, nextId, centerX + inch(0.14), accentY, centerX + inch(1.05), accentY, {
      name: "Cover accent rule right",
      lineColor: cover.accent,
      lineWidthPt: 1.25,
    });
    shapes.push(
      shapeXml(
        nextId(),
        "Cover accent diamond",
        "diamond",
        centerX - inch(0.08),
        accentY - inch(0.08),
        inch(0.16),
        inch(0.16),
        { fill: cover.accent }
      )
    );

    const count = houses.length;
    if (count > 0) {
      const columns = Math.ceil(Math.sqrt(count));
      const rows = Math.ceil(count / columns);
      const gapX = inch(0.34);
      const gapY = inch(0.26);
      const cellW = (gridWidth - gapX * (columns - 1)) / columns;
      const cellH = (gridHeight - gapY * (rows - 1)) / rows;

      // Faint cross rules behind the logo grid, as in the reference cover.
      for (let c = 1; c < columns; c++) {
        const x = gridLeft + c * cellW + (c - 0.5) * gapX;
        addLineShape(shapes, nextId, x, gridTop, x, gridBottom, {
          name: "Cover grid divider",
          lineColor: cover.divider,
          lineWidthPt: 0.75,
          lineAlpha: 26000,
        });
      }
      for (let r = 1; r < rows; r++) {
        const y = gridTop + r * cellH + (r - 0.5) * gapY;
        addLineShape(shapes, nextId, gridLeft, y, gridLeft + gridWidth, y, {
          name: "Cover grid divider",
          lineColor: cover.divider,
          lineWidthPt: 0.75,
          lineAlpha: 26000,
        });
      }

      houses.forEach((house, index) => {
        const col = index % columns;
        const row = Math.floor(index / columns);
        const cellX = gridLeft + col * (cellW + gapX);
        const cellY = gridTop + row * (cellH + gapY);
        if (!house.image) {
          shapes.push(
            textShape(nextId(), cellX, cellY, cellW, cellH, house.name || "", {
              name: "Missing house image",
              size: 20,
              bold: true,
              color: cover.titleColor,
              align: "ctr",
              anchor: "ctr",
              font: layout.font,
            })
          );
          return;
        }
        const box = fitContained(house.image, cellX, cellY, cellW, cellH);
        shapes.push(
          pictureXml(
            nextId(),
            house.relId,
            house.name || "House logo",
            box.x,
            box.y,
            box.cx,
            box.cy,
            {
              lineColor: cover.divider,
              lineWidthPt: 0.75,
              lineAlpha: 40000,
            }
          )
        );
      });
    }

    return slideDocumentXml(shapes, {
      slideW,
      slideH,
      background: cover.background,
    });
  }

  function winnerSlideXml(winners, theme, layout) {
    const slideW = layout.slideW;
    const slideH = layout.slideH;
    const winner = theme.winner;
    const shapes = [];
    let shapeId = 2;
    const nextId = () => shapeId++;

    // Thin gold geometry in the top-right and bottom-left, like the reference
    // winning-house slide.
    const right = slideW - inch(0.35);
    const top = inch(0.35);
    addLineShape(shapes, nextId, right - inch(1.15), top + inch(0.36), right - inch(0.18), top + inch(0.36), {
      name: "Winner ornament horizontal",
      lineColor: winner.accent,
      lineWidthPt: 0.75,
      lineAlpha: 65000,
    });
    addLineShape(shapes, nextId, right - inch(0.66), top - inch(0.18), right - inch(0.66), top + inch(0.68), {
      name: "Winner ornament vertical",
      lineColor: winner.accent,
      lineWidthPt: 0.75,
      lineAlpha: 65000,
    });
    addLineShape(shapes, nextId, right - inch(0.66), top - inch(0.18), right - inch(0.38), top - inch(0.18), {
      name: "Winner ornament tick top",
      lineColor: winner.accent,
      lineWidthPt: 0.75,
      lineAlpha: 65000,
    });
    addLineShape(shapes, nextId, right - inch(0.66), top + inch(0.68), right - inch(0.48), top + inch(0.68), {
      name: "Winner ornament tick bottom",
      lineColor: winner.accent,
      lineWidthPt: 0.75,
      lineAlpha: 65000,
    });
    shapes.push(
      shapeXml(
        nextId(),
        "Winner ornament diamond",
        "diamond",
        right - inch(0.74),
        top + inch(0.28),
        inch(0.16),
        inch(0.16),
        { lineColor: winner.accent, lineWidthPt: 0.75, lineAlpha: 65000 }
      )
    );
    shapes.push(
      shapeXml(
        nextId(),
        "Winner ornament corner diamond",
        "diamond",
        inch(0.3),
        slideH - inch(0.55),
        inch(0.24),
        inch(0.24),
        { lineColor: winner.accent, lineWidthPt: 0.75, lineAlpha: 65000 }
      )
    );

    // Rounded double-border stamp, deliberately slightly rotated.
    const stampW = inch(4.9);
    const stampH = inch(0.9);
    const stampX = Math.round((slideW - stampW) / 2);
    const stampY = inch(0.4);
    const stampRot = -3.2 * 60000;
    shapes.push(
      textShape(nextId(), stampX, stampY, stampW, stampH, winner.title, {
        name: "Winning house stamp",
        prst: "roundRect",
        size: 30,
        bold: true,
        color: winner.accent,
        align: "ctr",
        anchor: "ctr",
        font: layout.font,
        charSpacingPt: 1.5,
        lineColor: winner.accent,
        lineWidthPt: 2,
        rot: stampRot,
      })
    );
    shapes.push(
      shapeXml(
        nextId(),
        "Winning house stamp inner border",
        "roundRect",
        stampX + inch(0.07),
        stampY + inch(0.07),
        stampW - inch(0.14),
        stampH - inch(0.14),
        {
          lineColor: winner.accent,
          lineWidthPt: 0.75,
          lineAlpha: 80000,
          rot: stampRot,
        }
      )
    );

    const areaLeft = inch(0.65);
    const availableW = slideW - areaLeft * 2;
    const areaTop = inch(1.6);
    const areaBottom = slideH - inch(0.35);
    const areaH = areaBottom - areaTop;
    const maxH = Math.min(areaH, inch(4.25));
    const rowTop = areaTop + Math.round((areaH - maxH) / 2);

    const pictured = winners.filter((house) => house.image);
    if (pictured.length === 0) {
      shapes.push(
        textShape(nextId(), areaLeft, areaTop, availableW, areaH, "No scores yet", {
          name: "No winner placeholder",
          size: 24,
          color: winner.muted,
          align: "ctr",
          anchor: "ctr",
          font: layout.font,
        })
      );
    } else if (pictured.length === 1) {
      const maxW = Math.min(availableW, inch(5.4));
      const cellX = areaLeft + Math.round((availableW - maxW) / 2);
      const box = fitContained(pictured[0].image, cellX, rowTop, maxW, maxH);
      shapes.push(pictureXml(nextId(), pictured[0].relId, pictured[0].name || "Winning house", box.x, box.y, box.cx, box.cy));
    } else {
      const gap = inch(0.36);
      const cellW = (availableW - gap * (pictured.length - 1)) / pictured.length;
      pictured.forEach((house, index) => {
        const cellX = areaLeft + index * (cellW + gap);
        const box = fitContained(house.image, cellX, rowTop, cellW, maxH);
        shapes.push(pictureXml(nextId(), house.relId, house.name || "Winning house", box.x, box.y, box.cx, box.cy));
      });
    }

    return slideDocumentXml(shapes, {
      slideW,
      slideH,
      background: winner.background,
    });
  }

  /* ------------------------------------------------------------------ *
   * 6. Color normalization
   * ------------------------------------------------------------------ */

  function normalizeColors(input) {
    const c = input || {};
    return {
      title: stripHex(c.title) || "1F2937",
      subtitle: stripHex(c.subtitle) || "6B7280",
      headerBackground: stripHex(c.headerBackground) || "1F2937",
      headerText: stripHex(c.headerText) || "FFFFFF",
      bodyText: stripHex(c.bodyText) || "1F2937",
      cellFill: stripHex(c.cellFill) || "FFFFFF",
      totalFill: stripHex(c.totalFill) || "F1F5F9",
      highlightFill: stripHex(c.highlightFill) || "DBE6F2",
      highlightTotalFill: stripHex(c.highlightTotalFill) || "C3D4E6",
      border: stripHex(c.border) || "D1D5DB",
      rowAltFill: stripHex(c.rowAltFill) || "F7FAFC",
      cornerFill: stripHex(c.cornerFill) || "FFFFFF",
      pageBackground: stripHex(c.pageBackground) || "EEF3F9",
      pageBackgroundEnd: stripHex(c.pageBackgroundEnd) || "F8FAFC",
      cardFill: stripHex(c.cardFill) || "FFFFFF",
      cardBorder: stripHex(c.cardBorder) || "D9E2F0",
      subtitleFill: stripHex(c.subtitleFill) || "E8F0FE",
      subtitleText: stripHex(c.subtitleText) || "1D4ED8",
      houseColors: (c.houseColors || {}),
    };
  }

  function colorList(input, fallback) {
    if (!Array.isArray(input)) return fallback.slice();
    const colors = input.map((color) => stripHex(color)).filter(Boolean);
    return colors.length ? colors : fallback.slice();
  }

  function normalizeTheme(input) {
    const cover = (input && input.cover) || {};
    const winner = (input && input.winner) || {};
    return {
      cover: {
        title: cover.title == null ? DEFAULT_THEME.cover.title : String(cover.title),
        background: stripHex(cover.background) || DEFAULT_THEME.cover.background,
        titleColor: stripHex(cover.titleColor) || DEFAULT_THEME.cover.titleColor,
        accent: stripHex(cover.accent) || DEFAULT_THEME.cover.accent,
        divider: stripHex(cover.divider) || DEFAULT_THEME.cover.divider,
        fireworkColors: colorList(cover.fireworkColors, DEFAULT_THEME.cover.fireworkColors),
      },
      winner: {
        title: winner.title == null ? DEFAULT_THEME.winner.title : String(winner.title),
        background: stripHex(winner.background) || DEFAULT_THEME.winner.background,
        accent: stripHex(winner.accent) || DEFAULT_THEME.winner.accent,
        muted: stripHex(winner.muted) || DEFAULT_THEME.winner.muted,
      },
    };
  }

  /* ------------------------------------------------------------------ *
   * 7. Image parts
   * ------------------------------------------------------------------ */

  const MIME_TO_EXTENSION = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
  };

  const EXTENSION_TO_MIME = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
  };

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error("PptxExport: image bytes are required.");
  }

  function imageExtension(image) {
    const fromName = String(image.extension || "").replace(/^\./, "").toLowerCase();
    const fromMime = MIME_TO_EXTENSION[String(image.contentType || "").toLowerCase()];
    return fromName || fromMime || "";
  }

  function imageContentType(image, extension) {
    return (
      String(image.contentType || "").toLowerCase() ||
      EXTENSION_TO_MIME[String(extension || "").toLowerCase()] ||
      ""
    );
  }

  function attachImages(records) {
    const images = [];
    const attached = records.map((record) => {
      if (!record.media) return record;
      const relId = "rId" + (images.length + 2);
      images.push({ relId, media: record.media });
      return Object.assign({}, record, { relId });
    });
    return { records: attached, images };
  }

  /* ------------------------------------------------------------------ *
   * 8. Public API
   * ------------------------------------------------------------------ */

  async function buildBlob(input) {
    const data = input || {};
    const headers = data.headers || [];
    if (!headers.length) throw new Error("PptxExport: no table headers provided.");

    const colors = normalizeColors(data.colors);
    const theme = normalizeTheme(data);
    const layout = Object.assign({}, DEFAULT_LAYOUT, data.layout || {});
    const sourceHouses =
      Array.isArray(data.houses) && data.houses.length
        ? data.houses
        : headers.map((name) => ({
            name,
            color: String(name).trim().split(/\s+/)[0].toLowerCase(),
          }));

    const mediaParts = [];
    const houses = sourceHouses.map((house, index) => {
      const image = house.image || null;
      if (!image) return { name: house.name || headers[index] || "", color: house.color || "", image: null, media: null };

      const extension = imageExtension(image);
      const contentType = imageContentType(image, extension);
      if (!extension || !contentType) {
        throw new Error("PptxExport: unsupported image format for " + (house.name || "house"));
      }
      const media = {
        name: "image" + (mediaParts.length + 1) + "." + extension,
        extension,
        contentType,
        bytes: toBytes(image.bytes),
      };
      mediaParts.push(media);
      return {
        name: house.name || headers[index] || "",
        color: house.color || "",
        image,
        media,
      };
    });

    const cover = attachImages(houses);
    const winnerIndexes = Array.isArray(data.highlightCols) ? data.highlightCols : [];
    const winnerRecords = winnerIndexes.map((index) => houses[index]).filter(Boolean);
    const winner = attachImages(winnerRecords);

    const scoreSlides = scoreSlidesXml(data, colors, layout);
    const slideCount = 2 + scoreSlides.length; // cover + score pages + winner
    const zip = new ZipWriter();
    zip.add("[Content_Types].xml", contentTypesXml(slideCount, mediaParts));
    zip.add("_rels/.rels", rootRelsXml());
    zip.add("ppt/presentation.xml", presentationXml(layout.slideW, layout.slideH, slideCount));
    zip.add("ppt/_rels/presentation.xml.rels", presentationRelsXml(slideCount));
    zip.add("ppt/slideMasters/slideMaster1.xml", slideMasterXml());
    zip.add("ppt/slideMasters/_rels/slideMaster1.xml.rels", slideMasterRelsXml());
    zip.add("ppt/slideLayouts/slideLayout1.xml", slideLayoutXml());
    zip.add("ppt/slideLayouts/_rels/slideLayout1.xml.rels", slideLayoutRelsXml());
    zip.add("ppt/theme/theme1.xml", themeXml());
    zip.add("ppt/slides/slide1.xml", coverSlideXml(cover.records, theme, layout));
    zip.add("ppt/slides/_rels/slide1.xml.rels", slideRelsXml(cover.images));
    scoreSlides.forEach((xml, index) => {
      const slideNumber = index + 2;
      zip.add("ppt/slides/slide" + slideNumber + ".xml", xml);
      zip.add("ppt/slides/_rels/slide" + slideNumber + ".xml.rels", slideRelsXml([]));
    });
    zip.add("ppt/slides/slide" + slideCount + ".xml", winnerSlideXml(winner.records, theme, layout));
    zip.add("ppt/slides/_rels/slide" + slideCount + ".xml.rels", slideRelsXml(winner.images));
    mediaParts.forEach((part) => zip.add("ppt/media/" + part.name, part.bytes));

    return zip.generateBlob();
  }

  async function download(input) {
    const blob = await buildBlob(input);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = (input && input.fileName) || "export.pptx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  global.PptxExport = { buildBlob, download };
})(typeof window !== "undefined" ? window : globalThis);
