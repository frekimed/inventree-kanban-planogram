import { jsPDF } from 'jspdf';
import type { DisplayUnit, RackLayoutResponse } from '../types/planogram';
import { formatDimension, formatLayoutMode } from './geometry';

export interface PdfExportOptions {
  layout: RackLayoutResponse;
  stageDataUrl: string | null;
  displayUnit: DisplayUnit;
}

/**
 * Generate and download a laminated-ready Landscape Letter (11" x 8.5") PDF
 * wire-rack elevation guide with a shelf-by-shelf SKU index on Page 2+.
 */
export function exportRackGuidePdf({
  layout,
  stageDataUrl,
  displayUnit
}: PdfExportOptions): void {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter'
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 792 pt
  const pageHeight = doc.internal.pageSize.getHeight(); // 612 pt
  const margin = 32;
  const rackCode = layout.rack_code || layout.rack_name;
  const printDate = new Date().toISOString().slice(0, 10);
  const dims = layout.dimensions_mm;
  const dimsText = dims
    ? `Metro ${formatDimension(dims.width, displayUnit)} W x ${formatDimension(dims.depth, displayUnit)} D x ${formatDimension(dims.height, displayUnit)} H`
    : 'Custom Rack';

  // --- PAGE 1: Header & High-DPI Konva Elevation Snapshot ---
  doc.setFillColor(24, 52, 92);
  doc.rect(0, 0, pageWidth, 56, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(`2-BIN KANBAN WIRE-RACK GUIDE: ${rackCode}`, margin, 26);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `Location: ${layout.pathstring || rackCode}   |   ${dimsText}   |   Layout v${layout.layout_version}   |   Printed: ${printDate}`,
    margin,
    43
  );

  // Elevation image area
  const imgTop = 70;
  const imgMaxWidth = pageWidth - margin * 2;
  const imgMaxHeight = pageHeight - imgTop - 54;

  if (stageDataUrl) {
    doc.setDrawColor(210, 215, 220);
    doc.setLineWidth(0.75);
    doc.rect(margin, imgTop, imgMaxWidth, imgMaxHeight);
    doc.addImage(
      stageDataUrl,
      'PNG',
      margin + 4,
      imgTop + 4,
      imgMaxWidth - 8,
      imgMaxHeight - 8,
      undefined,
      'FAST'
    );
  } else {
    doc.setTextColor(120, 120, 120);
    doc.setFontSize(11);
    doc.text(
      'Rack elevation snapshot unavailable; see shelf-by-shelf SKU index on Page 2.',
      margin,
      imgTop + 24
    );
  }

  // Page 1 footer
  doc.setTextColor(90, 98, 106);
  doc.setFontSize(8.5);
  doc.text(
    '2-Bin Kanban Protocol: When Bin A is empty, scan the KANBAN barcode card to trigger replenishment and pull from Bin B. Zero-PHI supply guide.',
    margin,
    pageHeight - 18
  );
  doc.text('Page 1', pageWidth - margin - 32, pageHeight - 18);

  // --- PAGE 2+: Shelf-by-Shelf SKU Index Table ---
  doc.addPage('letter', 'landscape');

  const drawTableHeader = (pageNumber: number): number => {
    doc.setFillColor(24, 52, 92);
    doc.rect(0, 0, pageWidth, 42, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(
      `${rackCode} — Shelf-by-Shelf SKU Index (Layout v${layout.layout_version})`,
      margin,
      26
    );
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(
      `Printed ${printDate}  |  Page ${pageNumber}`,
      pageWidth - margin - 110,
      26
    );

    const headerY = 62;
    doc.setFillColor(238, 242, 247);
    doc.rect(margin, headerY - 12, pageWidth - margin * 2, 18, 'F');
    doc.setTextColor(33, 37, 41);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);

    const cols = [
      { label: 'Shelf', x: margin + 4 },
      { label: 'Slot / Bin Name', x: margin + 62 },
      { label: 'Supply Item', x: margin + 206 },
      { label: 'MMIS #', x: margin + 414 },
      { label: 'Bin Qty', x: margin + 492 },
      { label: 'Bin Template', x: margin + 540 },
      { label: '2-Bin Mode', x: margin + 624 },
      { label: 'Barcode', x: margin + 700 }
    ];
    for (const col of cols) {
      doc.text(col.label, col.x, headerY);
    }

    doc.setDrawColor(190, 196, 204);
    doc.line(margin, headerY + 6, pageWidth - margin, headerY + 6);
    return headerY + 20;
  };

  let pageNum = 2;
  let cursorY = drawTableHeader(pageNum);
  const shelfMap = new Map(layout.shelves.map((s) => [s.index, s.label]));
  const sortedBins = [...layout.bins].sort(
    (a, b) => a.shelf_index - b.shelf_index || a.x_offset_mm - b.x_offset_mm
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);

  if (sortedBins.length === 0) {
    doc.setTextColor(100, 100, 100);
    doc.text(
      'No Kanban bin slots configured on this rack.',
      margin + 4,
      cursorY
    );
  } else {
    sortedBins.forEach((bin, rowIdx) => {
      if (cursorY > pageHeight - 36) {
        doc.addPage('letter', 'landscape');
        pageNum += 1;
        cursorY = drawTableHeader(pageNum);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
      }

      if (rowIdx % 2 === 1) {
        doc.setFillColor(248, 249, 250);
        doc.rect(margin, cursorY - 10, pageWidth - margin * 2, 16, 'F');
      }

      const shelfLabel = shelfMap.get(bin.shelf_index) ?? `S${bin.shelf_index}`;
      const partName = bin.assigned_part?.name ?? '(Unassigned Slot)';
      const shortSlot = bin.name.replace(`${rackCode}-`, '');

      doc.setTextColor(33, 37, 41);
      doc.text(shelfLabel.slice(0, 11), margin + 4, cursorY);
      doc.text(shortSlot.slice(0, 26), margin + 62, cursorY);
      doc.text(partName.slice(0, 38), margin + 206, cursorY);
      doc.text(
        (bin.mmis_item_number || '-').slice(0, 14),
        margin + 414,
        cursorY
      );
      doc.text(String(bin.bin_qty), margin + 496, cursorY);
      doc.text(
        (bin.bin_template_id || '-').slice(0, 15),
        margin + 540,
        cursorY
      );
      doc.text(
        formatLayoutMode(bin.layout_mode).replace(' 2-Bin', '').slice(0, 14),
        margin + 624,
        cursorY
      );
      doc.text(bin.barcode_payload, margin + 700, cursorY);

      cursorY += 17;
    });
  }

  const safeFilename = `${rackCode.replace(/[^a-zA-Z0-9_-]/g, '_')}_v${layout.layout_version}_planogram.pdf`;
  doc.save(safeFilename);
}

export interface PaperWorksheetOptions {
  roomName?: string;
  unitName?: string;
  rackCode?: string;
}

/**
 * Generate a printable Landscape Letter (11" x 8.5") clipboard tally worksheet PDF
 * so staff can walk hospital supply rooms on paper before uploading CSV/Excel.
 */
export function exportPaperInventoryWorksheetPdf(
  options: PaperWorksheetOptions = {}
): void {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter'
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 792 pt
  const pageHeight = doc.internal.pageSize.getHeight(); // 612 pt
  const margin = 28;
  const contentWidth = pageWidth - margin * 2;
  const totalPages = 2;
  const rowsPerPage = 16;

  const drawPage = (pageNum: number) => {
    if (pageNum > 1) {
      doc.addPage('letter', 'landscape');
    }

    // Header Banner
    doc.setFillColor(24, 52, 92);
    doc.rect(0, 0, pageWidth, 48, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(
      'WIRE-RACK 2-BIN KANBAN — INITIAL INVENTORY TALLY WORKSHEET',
      margin,
      23
    );
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(
      `Walk each Metro rack top-to-bottom (S1 -> S5), left-to-right (Order 1, 2, 3...)   |   Page ${pageNum} of ${totalPages}`,
      margin,
      38
    );

    // Fill-in Supply Room & Rack Metadata Box
    const metaTop = 58;
    doc.setDrawColor(180, 188, 198);
    doc.setLineWidth(0.75);
    doc.rect(margin, metaTop, contentWidth, 44);

    doc.setTextColor(33, 37, 41);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    const unitVal = options.unitName || '__________________';
    const roomVal = options.roomName || '______________________';
    const rackVal = options.rackCode || '__________________________';
    doc.text(
      `Hospital: ____________   Unit / Dept: ${unitVal}   Supply Room: ${roomVal}   Rack Code: ${rackVal}`,
      margin + 8,
      metaTop + 16
    );
    doc.setFont('helvetica', 'normal');
    doc.text(
      'Metro Rack Size:  [ ] 48x18 (METRO-48x18x72)   [ ] 48x24 (METRO-48x24x72)   [ ] 60x24 (METRO-60x24x72)   [ ] 36x18   |   Staff / Date: _____________________',
      margin + 8,
      metaTop + 34
    );

    // Clear Bin Quick Reference Strip
    const refTop = 108;
    doc.setFillColor(240, 245, 252);
    doc.rect(margin, refTop, contentWidth, 20, 'F');
    doc.setTextColor(25, 75, 135);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.text(
      'Clear 12" Bin Codes:  QSB100 (2.75"W)  |  QSB101 / S-16292 (4.1"W)  |  QSB102 / S-16293 (6.6"W)  |  S-16294 (8.4"W)  |  QSB107 (11.1"W)    Shelves: S1=Top  S2=Eye  S3=Waist  S4=Low  S5=Bottom',
      margin + 6,
      refTop + 13
    );

    // Table Header
    const tableTop = 138;
    const cols = [
      { label: 'Shelf\n(1-5)', x: margin, w: 42 },
      { label: 'Order\n(L->R)', x: margin + 42, w: 42 },
      { label: 'Supply Item Name / Description', x: margin + 84, w: 226 },
      { label: 'SKU / MMIS #', x: margin + 310, w: 96 },
      { label: 'Bin Code', x: margin + 406, w: 72 },
      { label: 'Qty /\nBin', x: margin + 478, w: 46 },
      { label: 'CS Aisle', x: margin + 524, w: 72 },
      {
        label: 'Clinical Nicknames / Notes',
        x: margin + 596,
        w: contentWidth - 596
      }
    ];

    doc.setFillColor(232, 238, 246);
    doc.rect(margin, tableTop, contentWidth, 24, 'F');
    doc.setDrawColor(140, 150, 165);
    doc.rect(margin, tableTop, contentWidth, 24);
    doc.setTextColor(20, 28, 38);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);

    for (const col of cols) {
      doc.line(col.x, tableTop, col.x, tableTop + 24);
      const lines = col.label.split('\n');
      if (lines.length === 2) {
        doc.text(lines[0], col.x + 4, tableTop + 10);
        doc.text(lines[1], col.x + 4, tableTop + 20);
      } else {
        doc.text(col.label, col.x + 4, tableTop + 15);
      }
    }

    // Lined Write-In Rows
    const rowHeight = 25;
    for (let i = 0; i < rowsPerPage; i += 1) {
      const y = tableTop + 24 + i * rowHeight;
      if (i % 2 === 1) {
        doc.setFillColor(250, 251, 253);
        doc.rect(margin, y, contentWidth, rowHeight, 'F');
      }
      doc.setDrawColor(195, 202, 212);
      doc.rect(margin, y, contentWidth, rowHeight);
      for (const col of cols) {
        doc.line(col.x, y, col.x, y + rowHeight);
      }
    }

    // Zero-PHI Footer
    doc.setTextColor(95, 104, 114);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(
      'Key completed rows into the Kanban CSV/Excel template and upload via Rack Planogram -> Import Inventory. Non-PHI supply sheet — do not record patient information.',
      margin,
      pageHeight - 16
    );
  };

  for (let p = 1; p <= totalPages; p += 1) {
    drawPage(p);
  }

  const suffix = options.roomName
    ? `_${options.roomName.replace(/[^a-zA-Z0-9_-]/g, '_')}`
    : '';
  doc.save(`kanban_paper_inventory_worksheet${suffix}.pdf`);
}
