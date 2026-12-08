import { useEffect, useState, useCallback } from "react";
import api from "../services/api.js";
import QualitySticker from "./QualitySticker.jsx";

// ── Badge ──────────────────────────────────────────────────────────────────────
const BADGE_STYLES = {
  "Quarantined":        { bg: "#fff0d1", color: "#795914" },
  "Under Testing":      { bg: "#fff8e1", color: "#795914" },
  "Approved":           { bg: "#e6f2e7", color: "#27603b" },
  "Rejected":           { bg: "#fae7e5", color: "#a3332b" },
  "Pending":            { bg: "#f0f1ef", color: "#5a625c" },
  "Pending Inspection": { bg: "#f0f1ef", color: "#5a625c" },
  "Accepted":           { bg: "#e6f2e7", color: "#27603b" },
};
const Badge = ({ value }) => {
  const s = BADGE_STYLES[value] || { bg: "#f0f1ef", color: "#5a625c" };
  return (
    <span style={{ background: s.bg, color: s.color, padding: "3px 10px", borderRadius: 99, fontSize: 11, fontWeight: 700, whiteSpace: "nowrap" }}>
      {value}
    </span>
  );
};

// Items that can still be inspected
const INSPECTABLE = ["Pending Inspection", "Under Testing"];

const DECISION_OPTIONS = [
  { value: "Approved",      label: "✓ Approve" },
  { value: "Rejected",      label: "✕ Reject" },
  { value: "Under Testing", label: "◷ Send to Lab" },
];

export default function QualityInspections({ user }) {
  const [grns, setGrns]               = useState([]);
  const [loading, setLoading]         = useState(false);
  const [selectedGRN, setSelectedGRN] = useState(null);
  const [message, setMessage]         = useState("");
  const [toast, setToast]             = useState(null);

  // Per-item selection & decision state
  const [checkedItems, setCheckedItems]   = useState(new Set());
  const [itemDecisions, setItemDecisions] = useState({});

  // Sticker queue: array of { item, decision, grnId }
  const [stickerQueue, setStickerQueue] = useState([]);
  const [processing, setProcessing]     = useState(false);

  // ── loaders ───────────────────────────────────────────────────────────────
  const showToast = useCallback((text, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 6000);
  }, []);

  const loadGRNs = useCallback(async () => {
    setLoading(true);
    try {
      const [q, u] = await Promise.all([
        api.get("/inventory/goods-receipts?status=Quarantined"),
        api.get("/inventory/goods-receipts?status=Under+Testing"),
      ]);
      setGrns([...(q.items || []), ...(u.items || [])]);
    } catch (err) {
      setMessage("Failed to load GRNs: " + (err.message || "unknown error"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadGRNs(); }, [loadGRNs]);

  const reloadSelectedGRN = useCallback(async (grnId) => {
    try {
      const updated = await api.get(`/inventory/goods-receipts/${grnId}`);
      setSelectedGRN(updated);
      return updated;
    } catch { return null; }
  }, []);

  // ── selection ─────────────────────────────────────────────────────────────
  const selectGRN = (grn) => {
    setSelectedGRN(grn);
    setMessage("");
    setCheckedItems(new Set());
    setItemDecisions({});
    setStickerQueue([]);
    setProcessing(false);
  };

  const toggleItem = (itemId) => {
    setCheckedItems(prev => {
      const next = new Set(prev);
      next.has(itemId) ? next.delete(itemId) : next.add(itemId);
      return next;
    });
  };

  const setDecisionForItem = (itemId, decision) => {
    setItemDecisions(prev => ({ ...prev, [itemId]: decision }));
  };

  const selectAll = () => {
    if (!selectedGRN) return;
    const inspectable = (selectedGRN.items || []).filter(i => INSPECTABLE.includes(i.qualityStatus));
    setCheckedItems(new Set(inspectable.map(i => i._id)));
    const defaults = {};
    inspectable.forEach(i => { if (!itemDecisions[i._id]) defaults[i._id] = "Approved"; });
    setItemDecisions(prev => ({ ...defaults, ...prev }));
  };

  // ── processing ────────────────────────────────────────────────────────────
  const handleProcessSelected = () => {
    if (!selectedGRN || checkedItems.size === 0) {
      setMessage("Select at least one item to inspect.");
      return;
    }
    const missing = [...checkedItems].find(id => !itemDecisions[id]);
    if (missing) {
      const item = selectedGRN.items.find(i => i._id === missing);
      setMessage(`Choose a decision for "${item?.materialName || missing}" before proceeding.`);
      return;
    }
    setMessage("");
    const queue = (selectedGRN.items || [])
      .filter(i => checkedItems.has(i._id))
      .map(i => ({ item: i, decision: itemDecisions[i._id], grnId: selectedGRN._id }));
    setStickerQueue(queue);
    setProcessing(true);
  };

  // Call backend for one item
  const handleItemStickerDone = useCallback(async (entry) => {
    try {
      return await api.patch(
        `/inventory/goods-receipts/${entry.grnId}/items/${entry.item._id}/inspect`,
        { decision: entry.decision }
      );
    } catch (err) {
      showToast(`❌ ${entry.item.materialName}: ${err?.data?.message || err?.message || "Failed"}`, "error");
      return null;
    }
  }, [showToast]);

  // Advance queue; when empty reload GRN
  const advanceQueue = useCallback(async () => {
    setStickerQueue(prev => {
      const remaining = prev.slice(1);
      if (remaining.length === 0) {
        setProcessing(false);
        setCheckedItems(new Set());
        setItemDecisions({});
        const grnId = prev[0]?.grnId;
        if (grnId) {
          reloadSelectedGRN(grnId).then(updated => {
            if (!updated) return;
            const done = !updated.items?.some(i => INSPECTABLE.includes(i.qualityStatus));
            if (done) {
              loadGRNs();
              setSelectedGRN(null);
              showToast(`✅ All items inspected. GRN ${updated.grnNumber} is complete.`, "success");
            } else {
              showToast(`Items recorded. GRN ${updated.grnNumber} still has items pending inspection.`, "success");
            }
          });
        }
      }
      return remaining;
    });
  }, [reloadSelectedGRN, loadGRNs, showToast]);

  const currentQueueEntry = stickerQueue[0] || null;
  const queueTotal        = stickerQueue.length;   // counts down as we advance
  const currentIndex      = processing ? 1 : 0;    // always "1 of N" at start of each item

  const stickerGRN = currentQueueEntry ? {
    id:               selectedGRN?.grnNumber || "",
    material:         currentQueueEntry.item.materialName,
    receivedQty:      currentQueueEntry.item.receivedQty,
    unit:             currentQueueEntry.item.unit || "",
    supplier:         selectedGRN?.purchaseOrder?.supplier?.name || selectedGRN?.supplierName || "",
    batchNo:          currentQueueEntry.item.batchNumber || "",
    receivedDate:     currentQueueEntry.item.receivedDate
                        ? new Date(currentQueueEntry.item.receivedDate).toISOString().slice(0, 10)
                        : new Date().toISOString().slice(0, 10),
    quarantineSticker: selectedGRN?.quarantineSticker || "",
  } : null;

  const inspectableCount = (selectedGRN?.items || []).filter(i => INSPECTABLE.includes(i.qualityStatus)).length;

  // ── render ────────────────────────────────────────────────────────────────
  return (
    <>
      <section className="panel workflow-panel">
        <span className="eyebrow">QUALITY INCHARGE</span>
        <h2>Material Inspections</h2>
        <p className="muted">
          Select a GRN, check the items you want to inspect, choose a decision per item, then click "Process selected items". Each item gets its own sticker popup.
        </p>

        {/* ── Toast ── */}
        {toast && (
          <div style={{
            position: "fixed", top: 24, right: 24, zIndex: 9999,
            background: toast.type === "success" ? "#27603b" : toast.type === "error" ? "#a3332b" : "#3b4a42",
            color: "#fff", padding: "14px 20px", borderRadius: 10,
            boxShadow: "0 4px 20px rgba(0,0,0,0.18)", fontSize: 14,
            fontWeight: 600, maxWidth: 440, lineHeight: 1.5,
            display: "flex", alignItems: "center", gap: 12,
          }} role="status">
            <span style={{ flex: 1 }}>{toast.text}</span>
            <button onClick={() => setToast(null)} style={{ background: "none", border: "none", color: "#fff", fontSize: 18, cursor: "pointer", lineHeight: 1, padding: 0 }}>×</button>
          </div>
        )}

        {message && (
          <div className={`qc-result-banner ${message.startsWith("❌") ? "rejected" : "neutral"}`} role="status" style={{ marginBottom: 16 }}>
            {message}
          </div>
        )}

        <div className="quality-layout">
          {/* ── Queue ── */}
          <div className="quality-queue">
            <div className="section-heading">
              <h3>Awaiting inspection</h3>
              <span>{loading ? "…" : grns.length}</span>
            </div>
            {loading && <p className="muted" style={{ padding: 12 }}>Loading…</p>}
            {!loading && grns.length === 0 && (
              <p className="empty-state">No GRNs are waiting for inspection.</p>
            )}
            {grns.map(grn => (
              <button
                key={grn._id}
                className={`quality-queue-item ${selectedGRN?._id === grn._id ? "selected" : ""}`}
                onClick={() => selectGRN(grn)}
              >
                <b>{grn.poNumber}</b>
                <small>{grn.grnNumber} · {grn.items?.length || 0} item(s)</small>
                <small>{grn.purchaseOrder?.supplier?.name || grn.supplierName || "Unknown supplier"}</small>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 4 }}>
                  <Badge value={grn.status} />
                  {grn.quarantineSticker && (
                    <span style={{ fontFamily: "monospace", fontSize: 10, color: "#795914" }}>{grn.quarantineSticker}</span>
                  )}
                </div>
              </button>
            ))}
          </div>

          {/* ── Decision panel ── */}
          {selectedGRN && (
            <div className="quality-form">
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 4, flexWrap: "wrap", gap: 8 }}>
                <div>
                  <h3 style={{ margin: 0 }}>{selectedGRN.grnNumber}</h3>
                  <p className="muted" style={{ margin: "4px 0 0" }}>
                    PO: {selectedGRN.poNumber} · {selectedGRN.purchaseOrder?.supplier?.name || selectedGRN.supplierName} · <Badge value={selectedGRN.status} />
                  </p>
                  {selectedGRN.quarantineSticker && (
                    <p style={{ fontFamily: "monospace", fontSize: 12, color: "#795914", margin: "6px 0 0" }}>
                      Quarantine Sticker: {selectedGRN.quarantineSticker}
                    </p>
                  )}
                </div>
                {inspectableCount > 0 && (
                  <button type="button" className="secondary" style={{ fontSize: 12, padding: "5px 12px" }} onClick={selectAll}>
                    Select all pending ({inspectableCount})
                  </button>
                )}
              </div>

              {/* ── Items table with checkboxes ── */}
              <div className="table-wrap" style={{ marginTop: 16, marginBottom: 20 }}>
                <table style={{ fontSize: 13 }}>
                  <thead>
                    <tr>
                      <th style={{ width: 32 }}></th>
                      <th>Material</th>
                      <th>Batch/Lot</th>
                      <th>Qty</th>
                      <th>Unit</th>
                      <th>QC Status</th>
                      <th>Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(selectedGRN.items || []).map(item => {
                      const canInspect = INSPECTABLE.includes(item.qualityStatus);
                      const isChecked  = checkedItems.has(item._id);
                      return (
                        <tr key={item._id} style={{ background: isChecked ? "#f3fbf4" : "", opacity: canInspect ? 1 : 0.6 }}>
                          <td>
                            {canInspect && (
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleItem(item._id)}
                                style={{ width: 15, height: 15, cursor: "pointer" }}
                              />
                            )}
                          </td>
                          <td>
                            <b>{item.materialName}</b>
                            <br />
                            <span style={{ fontSize: 11, color: "#7a8a7e" }}>{item.materialCode}</span>
                          </td>
                          <td>{item.batchNumber || "—"}</td>
                          <td>{item.receivedQty}</td>
                          <td>{item.unit}</td>
                          <td><Badge value={item.qualityStatus || "Pending Inspection"} /></td>
                          <td>
                            {canInspect && isChecked ? (
                              <select
                                value={itemDecisions[item._id] || "Approved"}
                                onChange={e => setDecisionForItem(item._id, e.target.value)}
                                style={{ padding: "4px 8px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd6cc", background: "#fff" }}
                              >
                                {DECISION_OPTIONS.map(o => (
                                  <option key={o.value} value={o.value}>{o.label}</option>
                                ))}
                              </select>
                            ) : canInspect ? (
                              <span style={{ fontSize: 12, color: "#7a8a7e" }}>— check to set —</span>
                            ) : (
                              <span style={{ fontSize: 12, color: "#7a8a7e" }}>Done</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* ── Process button ── */}
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="primary"
                  disabled={checkedItems.size === 0}
                  onClick={handleProcessSelected}
                >
                  Process {checkedItems.size > 0
                    ? `${checkedItems.size} selected item${checkedItems.size > 1 ? "s" : ""}`
                    : "selected items"}
                </button>
                <span className="muted" style={{ fontSize: 12 }}>
                  Each item will get its own sticker popup.
                </span>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ── Sticker modal overlay — rendered as a fixed overlay outside the section ── */}
      {processing && currentQueueEntry && stickerGRN && (
        <div
          style={{
            position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)",
            zIndex: 300, display: "flex", alignItems: "flex-start",
            justifyContent: "center", padding: "32px 16px", overflowY: "auto",
          }}
        >
          <div style={{
            background: "#fff", borderRadius: 16, width: "min(100%, 860px)",
            padding: "28px 28px 24px", boxShadow: "0 24px 60px rgba(0,0,0,0.25)",
            display: "flex", flexDirection: "column", gap: 0,
            maxHeight: "calc(100vh - 64px)", overflowY: "auto",
          }}>
            {/* Modal header */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20 }}>
              <div>
                <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: ".1em", color: "#64736a" }}>
                  {queueTotal} ITEM{queueTotal !== 1 ? "S" : ""} REMAINING IN THIS BATCH
                </span>
                <h2 style={{ margin: "5px 0 2px", fontSize: 20 }}>{currentQueueEntry.item.materialName}</h2>
                <p style={{ margin: 0, fontSize: 13, color: "#59675f" }}>
                  Decision:{" "}
                  <b style={{
                    color: currentQueueEntry.decision === "Approved" ? "#27603b"
                      : currentQueueEntry.decision === "Rejected" ? "#a3332b"
                      : "#795914",
                  }}>
                    {currentQueueEntry.decision}
                  </b>
                  {" · "}{currentQueueEntry.item.receivedQty} {currentQueueEntry.item.unit}
                  {currentQueueEntry.item.batchNumber ? ` · Batch: ${currentQueueEntry.item.batchNumber}` : ""}
                </p>
              </div>
              <button
                type="button"
                title="Skip sticker and record decision"
                onClick={async () => {
                  await handleItemStickerDone(currentQueueEntry);
                  await advanceQueue();
                }}
                style={{ background: "none", border: "none", fontSize: 24, color: "#7a8a7e", cursor: "pointer", lineHeight: 1, padding: 0, marginLeft: 12, flexShrink: 0 }}
              >
                ×
              </button>
            </div>

            {/* Sticker form + preview */}
            <QualitySticker
              key={`${currentQueueEntry.grnId}-${currentQueueEntry.item._id}`}
              grn={stickerGRN}
              decision={currentQueueEntry.decision}
              user={user}
              onPrint={async () => {
                await handleItemStickerDone(currentQueueEntry);
                await advanceQueue();
              }}
            />

            {/* Skip link */}
            <div style={{ marginTop: 14, textAlign: "right" }}>
              <button
                type="button"
                style={{ background: "none", border: "none", fontSize: 13, color: "#7a8a7e", cursor: "pointer", textDecoration: "underline" }}
                onClick={async () => {
                  await handleItemStickerDone(currentQueueEntry);
                  await advanceQueue();
                }}
              >
                Skip sticker — record decision only &amp; continue
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
