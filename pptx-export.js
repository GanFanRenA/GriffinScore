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
 *   - slide builder       : turns table data into slide1.xml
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
    labelW: 3840480, // 4.2in
    rowH: 365760, // 0.4in
    titleY: 274320, // 0.3in
    titleH: 548640, // 0.6in
    subtitleY: 868680, // 0.95in
    subtitleH: 365760, // 0.4in
    tableY: 1371600, // 1.5in
    borderPt: 0.75,
    font: "Arial",
    titleSizePt: 26,
    subtitleSizePt: 15,
  };

  /* ------------------------------------------------------------------ *
   * 4. Fixed package parts (one function per part)
   * ------------------------------------------------------------------ */

  function contentTypesXml() {
    return (
      XML_DECL +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
      '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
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

  function presentationXml(slideW, slideH) {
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
      '<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>' +
      '<p:sldSz cx="' +
      slideW +
      '" cy="' +
      slideH +
      '"/>' +
      '<p:notesSz cx="6858000" cy="9144000"/>' +
      "</p:presentation>"
    );
  }

  function presentationRelsXml() {
    return (
      XML_DECL +
      '<Relationships ' +
      NS_REL +
      ">" +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>' +
      "</Relationships>"
    );
  }

  function slideRelsXml() {
    return (
      XML_DECL +
      '<Relationships ' +
      NS_REL +
      ">" +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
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
   * 5. Slide builder (title + subtitle + table)
   * ------------------------------------------------------------------ */

  function run(text, opts) {
    const o = opts || {};
    const attrs = ['lang="en-US"', 'sz="' + Math.round((o.size || 14) * 100) + '"'];
    if (o.bold) attrs.push('b="1"');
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

  function textShape(id, x, y, cx, cy, text, opts) {
    const o = opts || {};
    const anchor = o.anchor || "t";
    const align = o.align || "l";
    return (
      "<p:sp>" +
      '<p:nvSpPr><p:cNvPr id="' +
      id +
      '" name="' +
      escapeXml(o.name || "") +
      '"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>' +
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
      "</p:spPr>" +
      "<p:txBody>" +
      '<a:bodyPr wrap="square" rtlCol="0" anchor="' +
      anchor +
      '"/>' +
      "<a:lstStyle/>" +
      paragraph(run(text, o), align) +
      "</p:txBody>" +
      "</p:sp>"
    );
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
      "<a:tcPr>" +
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
    const cellBase = { borderPt, font };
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
          fill: ci === 0 ? colors.headerBackground : colors.houseColors[h] || colors.headerBackground,
          color: colors.headerText,
          bold: true,
          align: "ctr",
          valign: "mid",
        })
      );
    rows.push('<a:tr h="' + rowH + '">' + headerCells.join("") + "</a:tr>");

    // Body rows.
    (data.rows || []).forEach((r) => {
      const boldSet = r.bold || [];
      const cells = [r.label].concat(r.values || []).map((v, ci) =>
        cellXml(v, {
          ...cellBase,
          size: data.fontSize,
          fill: isWinner(ci) ? colors.highlightFill : colors.cellFill,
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

  function slideXml(data, colors, layout) {
    const slideW = layout.slideW;
    const slideH = layout.slideH;
    const margin = layout.margin;
    const tableW = slideW - 2 * margin;
    const labelW = layout.labelW;
    const houseW = Math.round((tableW - labelW) / data.headers.length);
    const rowH = layout.rowH;
    const fontSize = data.fontSize || 14;

    const colW = [labelW].concat(data.headers.map(() => houseW));

    const shapes = [];
    if (data.title) {
      shapes.push(
        textShape(2, margin, layout.titleY, tableW, layout.titleH, data.title, {
          size: layout.titleSizePt,
          bold: true,
          color: colors.title,
          align: "l",
          font: layout.font,
        })
      );
    }
    if (data.subtitle) {
      shapes.push(
        textShape(3, margin, layout.subtitleY, tableW, layout.subtitleH, data.subtitle, {
          size: layout.subtitleSizePt,
          color: colors.subtitle,
          align: "l",
          font: layout.font,
        })
      );
    }
    shapes.push(
      tableXml(4, margin, layout.tableY, tableW, colW, rowH, layout.borderPt, layout.font, data, colors)
    );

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
      houseColors: (c.houseColors || {}),
    };
  }

  /* ------------------------------------------------------------------ *
   * 7. Public API
   * ------------------------------------------------------------------ */

  async function buildBlob(input) {
    const data = input || {};
    const headers = data.headers || [];
    if (!headers.length) throw new Error("PptxExport: no table headers provided.");

    const colors = normalizeColors(data.colors);
    const layout = Object.assign({}, DEFAULT_LAYOUT, data.layout || {});

    const zip = new ZipWriter();
    zip.add("[Content_Types].xml", contentTypesXml());
    zip.add("_rels/.rels", rootRelsXml());
    zip.add("ppt/presentation.xml", presentationXml(layout.slideW, layout.slideH));
    zip.add("ppt/_rels/presentation.xml.rels", presentationRelsXml());
    zip.add("ppt/slideMasters/slideMaster1.xml", slideMasterXml());
    zip.add("ppt/slideMasters/_rels/slideMaster1.xml.rels", slideMasterRelsXml());
    zip.add("ppt/slideLayouts/slideLayout1.xml", slideLayoutXml());
    zip.add("ppt/slideLayouts/_rels/slideLayout1.xml.rels", slideLayoutRelsXml());
    zip.add("ppt/theme/theme1.xml", themeXml());
    zip.add("ppt/slides/slide1.xml", slideXml(data, colors, layout));
    zip.add("ppt/slides/_rels/slide1.xml.rels", slideRelsXml());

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
