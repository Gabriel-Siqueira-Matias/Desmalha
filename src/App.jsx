import React, { useState, useRef, useEffect, useCallback } from "react";
import { create, all } from "mathjs";

const math = create(all);

/*
Circuit Editor — Versão FINAL (Consistência de Ordem e Sinais KVL)
Lógica da Análise de Malhas:
- Sentido de Malha (i) forçado para ser SEMPRE HORÁRIO (CW) usando geometria.
- Matriz [A]: Resistências Próprias (diagonal) Positivas; Mútuas (fora da diagonal) Negativas.
- Vetor [B] (Convenção Interna): Subida (- para +) = -V; Queda (+ para -) = +V.
- VETOR [B] FINAL: Invertido por -1 para se adequar à convenção final do usuário.
- Convenção da Fonte V: O primeiro ponto de clique (el.a) é o NEGATIVO (-), o segundo (el.b) é o POSITIVO (+).
*/

/* ---------- Helpers ---------- */
const DIST_POINT_PICK = 10;

function getMousePosOnCanvas(canvas, evt) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  return {
    x: (evt.clientX - rect.left) * scaleX,
    y: (evt.clientY - rect.top) * scaleY,
  };
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function nextId(prefix, counterRef) {
  const id = `${prefix}${counterRef.current++}`;
  return id;
}

/* ---------- Component ---------- */
export default function App() {
  // Data state
  const [points, setPoints] = useState([]);
  const [elements, setElements] = useState([]);
  const [meshes, setMeshes] = useState([]);

  // UI / Interaction state
  const [tool, setTool] = useState("select");
  const [placement, setPlacement] = useState(null);
  const [selected, setSelected] = useState({ kind: null, id: null });
  const [solveResult, setSolveResult] = useState(null);

  // refs
  const canvasRef = useRef(null);
  const counterRef = useRef(1);
  const requestRef = useRef(null);
  const draggingRef = useRef(null);

  // Canvas internal resolution
  const canvasWidth = 1200;
  const canvasHeight = 800;

  /* ---------- Utility functions for points/elements ---------- */
  const findPointNear = useCallback(
    (pos) => {
      return points.find((p) => distance(p, pos) <= DIST_POINT_PICK);
    },
    [points]
  );

  const createPointAt = useCallback(
    (pos) => {
      const id = nextId("P", counterRef);
      const pt = { id, x: pos.x, y: pos.y };
      setPoints((prev) => [...prev, pt]);
      return pt;
    },
    []
  );

  /* ---------- Graph helpers & cycle detection ---------- */
  const buildCycleElementsFromPath = useCallback(
    (path, uId, vId, newEdgeId) => {
      const cyclePointIds = [...path];
      const cycleElementIds = [];
      for (let i = 0; i < path.length - 1; i++) {
        const a = path[i];
        const b = path[i + 1];
        const el = elements.find(
          (e) => (e.a === a && e.b === b) || (e.a === b && e.b === a)
        );
        if (!el) {
          return null;
        }
        cycleElementIds.push(el.id);
      }
      cycleElementIds.push(newEdgeId);
      return { cyclePointIds, cycleElementIds };
    },
    [elements]
  );

  const getMeshCenter = useCallback((pointIds) => {
    const pts = pointIds.map(pid => points.find(p => p.id === pid)).filter(Boolean);
    if (pts.length === 0) return { x: 0, y: 0 };
    const total = pts.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
    return { x: total.x / pts.length, y: total.y / pts.length };
  }, [points]);
  
  // NOVO: Verifica se os pontos estão em ordem Horária (Clockwise - CW)
  const isClockwise = useCallback((pointIds) => {
    let sum = 0;
    // Precisa do array de objetos ponto para as coordenadas
    const pts = pointIds.map(pid => points.find(p => p.id === pid)).filter(Boolean);
    if (pts.length < 3) return true; 
    
    for (let i = 0; i < pts.length; i++) {
        const p1 = pts[i];
        const p2 = pts[(i + 1) % pts.length];
        // Em coordenadas de tela (Y positivo para baixo): CW se a soma for negativa
        sum += (p2.x - p1.x) * (p2.y + p1.y); 
    }
    return sum < 0; // True se for Horário (CW)
  }, [points]);

  // --- FUNÇÃO DE REVALIDAÇÃO E DETECÇÃO DE CICLOS GLOBAL (COM ORDEM FORÇADA) ---
  const detectCyclesForAllElements = useCallback(() => {
    let currentMeshes = [];
    const adj = {};
    points.forEach((p) => (adj[p.id] = new Set()));
    elements.forEach((e) => {
        adj[e.a].add(e.b);
        adj[e.b].add(e.a);
    });

    const isExistingMesh = (newElementIds) => {
        const newSet = new Set(newElementIds.sort());
        return currentMeshes.some(m => {
            const mElements = new Set(m.elementIds.sort());
            if (mElements.size !== newSet.size) return false;
            for (const v of mElements) if (!newSet.has(v)) return false;
            return true;
        });
    };
    
    elements.forEach(newEl => {
        const aId = newEl.a;
        const bId = newEl.b;
        const newEdgeId = newEl.id;

        const q = [aId];
        const parent = { [aId]: null };
        let pathExists = false;
        
        const currentElements = elements.filter(e => e.id !== newEdgeId);
        
        while (q.length) {
            const cur = q.shift();
            if (cur === bId) {
                pathExists = true;
                break;
            }
            
            for (const nei of adj[cur]) {
                const connectingElement = currentElements.find(e => 
                    (e.a === cur && e.b === nei) || (e.a === nei && e.b === cur)
                );
                
                if (parent[nei] === undefined && connectingElement) {
                    parent[nei] = cur;
                    q.push(nei);
                }
            }
        }
        
        if (pathExists) {
            const path = [];
            let cur = bId;
            while (cur !== null) {
                path.push(cur);
                cur = parent[cur];
            }
            path.reverse();

            const res = buildCycleElementsFromPath(path, aId, bId, newEdgeId);
            
            if (res && res.cycleElementIds.length >= 3) {
                let currentPointIds = [...res.cyclePointIds];

                // CORREÇÃO CRÍTICA: FORÇAR A ORDEM HORÁRIA (CW)
                if (!isClockwise(currentPointIds)) {
                    currentPointIds.reverse();
                }

                if (!isExistingMesh(res.cycleElementIds)) {
                    const mid = nextId("M", counterRef);
                    const center = getMeshCenter(currentPointIds);
                    const newMesh = {
                        id: mid,
                        pointIds: currentPointIds, // Agora garantido ser CW
                        elementIds: res.cycleElementIds,
                        center: center,
                        current: null,
                    };
                    currentMeshes.push(newMesh);
                }
            }
        }
    });
    setMeshes(currentMeshes);
  }, [points, elements, getMeshCenter, buildCycleElementsFromPath, isClockwise]); 

  const addElementBetween = useCallback(
    (a, b, type, value = type === "R" ? 10 : (type === "V" || type === "I" ? 5 : 0)) => {
      const exists = elements.find(
        (el) =>
          (el.a === a.id && el.b === b.id) || (el.a === b.id && el.b === a.id)
      );
      if (exists) return null;

      const id = nextId("E", counterRef);
      // Para Fonte V: A é Negativo (-), B é Positivo (+).
      const el = { id, type, a: a.id, b: b.id, value };
      setElements((prev) => [...prev, el]); 

      return el;
    },
    [elements]
  );

  const removeElementById = (id) => {
    setElements((prev) => prev.filter((e) => e.id !== id));
    setSolveResult(null); 
  };

  /* ---------- Efeito para Revalidação Estrutural ---------- */
  useEffect(() => {
      detectCyclesForAllElements();
      setSolveResult(null);
  }, [elements, points, detectCyclesForAllElements]);


  /* ---------- Drawing (Simbologia Final) ---------- */
  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    
    // Clear and grid
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#071426"; // Cor de fundo do Canvas
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const gridStep = 40;
    ctx.strokeStyle = "#062028";
    ctx.lineWidth = 1;
    for (let x = 0; x < canvas.width; x += gridStep) { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, canvas.height); ctx.stroke(); }
    for (let y = 0; y < canvas.height; y += gridStep) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(canvas.width, y + 0.5); ctx.stroke(); }

    // Draw meshes & mesh current labels
    meshes.forEach((m, idx) => {
      if (m.pointIds.length < 3) return;
      ctx.beginPath();
      const first = points.find((p) => p.id === m.pointIds[0]);
      if (!first) return;
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < m.pointIds.length; i++) {
        const pp = points.find((p) => p.id === m.pointIds[i]);
        if (!pp) return;
        ctx.lineTo(pp.x, pp.y);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(88, 28, 135, 0.08)";
      ctx.fill();
      ctx.strokeStyle = "#7c3aed";
      ctx.lineWidth = 2;
      ctx.stroke();

      const center = m.center;
      ctx.save();
      ctx.translate(center.x, center.y);
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 30, Math.PI * 0.25, Math.PI * 2.25);
      ctx.stroke();
      ctx.save();
      ctx.rotate(Math.PI * 0.25);
      ctx.moveTo(30, 0);
      ctx.lineTo(25, -5);
      ctx.moveTo(30, 0);
      ctx.lineTo(35, -5);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = "#facc15";
      ctx.font = "bold 16px Arial";
      ctx.textAlign = "center";
      ctx.fillText(`i${idx + 1}`, 0, -35);
      ctx.restore();
    });

    // draw elements (lines + symbols)
    elements.forEach((el) => {
      const a = points.find((p) => p.id === el.a);
      const b = points.find((p) => p.id === el.b);
      if (!a || !b) return;

      const isSelected = selected.kind === "element" && selected.id === el.id;
      
      // Line (Elemento)
      ctx.lineWidth = el.type === 'W' ? 2 : 4;
      ctx.strokeStyle = isSelected ? "#34d399" : el.type === 'W' ? "#e0e7ff" : "#9ca3af";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      // Symbol geometry setup
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      
      let angle = Math.atan2(dy, dx);
      
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);

      // draw symbol depending on type
      if (el.type === "R") {
        // Resistor
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        const zig = 6;
        ctx.moveTo(-30, 0);
        for (let i = 0; i < zig; i++) {
          const tx = -30 + (i + 1) * (60 / zig);
          const ty = i % 2 === 0 ? -8 : 8;
          ctx.lineTo(tx, ty);
        }
        ctx.lineTo(30, 0);
        ctx.stroke();
      } else if (el.type === "V") {
        // Fonte de Tensão
        ctx.fillStyle = "#071426";
        ctx.fillRect(-20, -10, 40, 20); 
        
        ctx.strokeStyle = "#60a5fa";
        ctx.lineWidth = 2;
        
        const offset = 8;
        const longLineLength = 8;
        const shortLineLength = 4;
        
        // Traço Curto (Negativo - lado A)
        ctx.beginPath();
        ctx.moveTo(-offset, -shortLineLength);
        ctx.lineTo(-offset, shortLineLength);
        ctx.stroke();
        
        // Traço Longo (Positivo - lado B)
        ctx.beginPath();
        ctx.moveTo(offset, -longLineLength);
        ctx.lineTo(offset, longLineLength);
        ctx.stroke();
        
      } else if (el.type === "I") {
        // Current source
        ctx.fillStyle = "#071426";
        ctx.fillRect(-20, -20, 40, 40); 

        ctx.beginPath();
        ctx.strokeStyle = "#34d399";
        ctx.lineWidth = 2;
        ctx.arc(0, 0, 16, 0, Math.PI * 2);
        ctx.stroke();
        // Seta (A->B)
        ctx.strokeStyle = "#34d399";
        ctx.lineWidth = 2;
        ctx.beginPath();
        
        ctx.moveTo(-10, 0); 
        ctx.lineTo(10, 0); 
        
        ctx.moveTo(10, 0); 
        ctx.lineTo(5, -5); 
        ctx.moveTo(10, 0); 
        ctx.lineTo(5, 5); 

        ctx.stroke();
      }

      ctx.restore();
      
      // element label (value)
      if (el.type !== 'W') {
        ctx.save();
        ctx.fillStyle = "rgba(7, 20, 38, 0.7)"; 
        ctx.fillRect(cx - 30, cy - 30, 60, 20);
        ctx.fillStyle = "#e6eef6";
        ctx.font = "12px Arial";
        ctx.textAlign = "center";
        const label = el.type === "R" ? `${el.value}Ω` : `${el.value}${el.type === "V" ? "V" : "A"}`;
        ctx.fillText(label, cx, cy - 18); 
        ctx.restore();
      }
    });

    // draw points
    points.forEach((p) => {
      ctx.beginPath();
      ctx.fillStyle = selected.kind === "point" && selected.id === p.id ? "#06b6d4" : "#a7f3d0";
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#04121a";
      ctx.lineWidth = 2;
      ctx.stroke();
      
      // Label do Ponto
      ctx.save();
      ctx.fillStyle = "rgba(7, 20, 38, 0.9)"; 
      ctx.fillRect(p.x + 10, p.y - 12, 28, 20); 
      ctx.restore();
      
      ctx.fillStyle = "#a7f3d0"; 
      ctx.font = "bold 14px Arial"; 
      ctx.textAlign = "left";
      ctx.fillText(p.id, p.x + 12, p.y + 4); 
    });

    // placement preview
    if (placement && placement.firstId) {
      const aPt = points.find((p) => p.id === placement.firstId);
      if (aPt) {
        ctx.beginPath();
        ctx.strokeStyle = "#f97316";
        ctx.lineWidth = 3;
        ctx.arc(aPt.x, aPt.y, 14, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }, [points, elements, meshes, selected, placement]);

  // draw on each frame
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvasWidth * dpr;
    canvas.height = canvasHeight * dpr;
    canvas.style.width = "100%";
    canvas.style.height = "calc(100vh - 80px)";
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    drawCanvas();

    if (requestRef.current) cancelAnimationFrame(requestRef.current);
    const loop = () => {
      drawCanvas();
      requestRef.current = requestAnimationFrame(loop);
    };
    requestRef.current = requestAnimationFrame(loop);
    return () => {
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    }
  }, [drawCanvas, canvasWidth, canvasHeight]);

  /* ---------- Placement flow / Dragging points ---------- */
  const onCanvasClick = useCallback(
    (evt) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const pos = getMousePosOnCanvas(canvas, evt);
      const nearPt = findPointNear(pos);

      if (tool === "point") {
        if (nearPt) {
          setSelected({ kind: "point", id: nearPt.id });
        } else {
          const newPt = createPointAt(pos);
          setSelected({ kind: "point", id: newPt.id });
        }
        return;
      }

      if (tool === "resistor" || tool === "vsource" || tool === "isource" || tool === "wire") {
        const elementType = tool === "resistor" ? "R" : tool === "vsource" ? "V" : tool === "isource" ? "I" : "W";
        if (!placement) {
          if (nearPt) {
            setPlacement({ firstId: nearPt.id });
            setSelected({ kind: "point", id: nearPt.id });
          } else {
            const created = createPointAt(pos);
            setPlacement({ firstId: created.id });
            setSelected({ kind: "point", id: created.id });
          }
          return;
        } else {
          let a = points.find((p) => p.id === placement.firstId);
          let b = nearPt ? nearPt : createPointAt(pos);
          if (!a || !b) {
            setPlacement(null);
            return;
          }
          // Lembrete: O PRIMEIRO PONTO (a) é o NEGATIVO (-), o SEGUNDO (b) é o POSITIVO (+) para Fontes V.
          addElementBetween(a, b, elementType);
          setPlacement(null);
          setSelected({ kind: "element", id: null });
          return;
        }
      }

      if (tool === "select") {
        if (nearPt) {
          setSelected({ kind: "point", id: nearPt.id });
          return;
        }
        const elFound = elements.find((el) => {
          const a = points.find((p) => p.id === el.a);
          const b = points.find((p) => p.id === el.b);
          if (!a || !b) return false;
          const px = pos.x, py = pos.y;
          const x1 = a.x, y1 = a.y, x2 = b.x, y2 = b.y;
          const l2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
          let t = 0;
          if (l2 > 0) t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2;
          t = Math.max(0, Math.min(1, t));
          const projx = x1 + t * (x2 - x1);
          const projy = y1 + t * (y2 - y1);
          const d = Math.hypot(px - projx, py - projy);
          return d < 10;
        });
        if (elFound) {
          setSelected({ kind: "element", id: elFound.id });
          return;
        }
        setSelected({ kind: null, id: null });
      }
    },
    [tool, placement, points, elements, findPointNear, createPointAt, addElementBetween]
  );

  const onPointerDown = useCallback(
    (evt) => {
      if (tool !== "select") return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const pos = getMousePosOnCanvas(canvas, evt);
      const p = findPointNear(pos);
      if (p) {
        draggingRef.current = { pointId: p.id, offsetX: pos.x - p.x, offsetY: pos.y - p.y };
        setSelected({ kind: "point", id: p.id });
      }
    },
    [tool, findPointNear]
  );

  const onPointerMove = useCallback(
    (evt) => {
      const dr = draggingRef.current;
      if (!dr) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const pos = getMousePosOnCanvas(canvas, evt);
      setPoints((prev) => prev.map((pt) => (pt.id === dr.pointId ? { ...pt, x: pos.x - dr.offsetX, y: pos.y - dr.offsetY } : pt)));
      setMeshes((prev) => prev.map(m => ({...m, center: getMeshCenter(m.pointIds)})));
    },
    [getMeshCenter]
  );

  const onPointerUp = useCallback(() => {
    draggingRef.current = null;
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    c.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      c.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [onPointerDown, onPointerMove, onPointerUp]);

  /* ---------- Mesh solver (mesh analysis) - FINAL CORREÇÃO DE SINAIS VETOR B ---------- */
  const solveMeshes = useCallback(() => {
    setSolveResult(null);
    const resistiveMeshes = meshes.filter(m => m.elementIds.some(eid => elements.find(e => e.id === eid)?.type === 'R'));

    if (resistiveMeshes.length === 0) {
      setSolveResult({ error: "Nenhuma malha com resistor detectada para análise." });
      return;
    }
    const m = resistiveMeshes.length;
    const A = Array.from({ length: m }, () => Array.from({ length: m }, () => 0));
    const B = Array.from({ length: m }, () => 0);

    const getElemBetween = (aId, bId) =>
      elements.find((el) => (el.a === aId && el.b === bId) || (el.a === bId && el.b === aId));

    for (let i = 0; i < m; i++) {
      const mesh = resistiveMeshes[i];
      const pids = mesh.pointIds;
      // KVL Loop: Percurso de 'a' para 'b'. A ordem de pids é garantida como Horária (CW).
      for (let k = 0; k < pids.length; k++) {
        const a = pids[k]; // Ponto de partida do trecho da malha
        const b = pids[(k + 1) % pids.length]; // Ponto de chegada do trecho
        
        const el = getElemBetween(a, b);
        if (!el) continue;
        
        const R = el.type === "R" ? el.value : 0;
        if (el.type === "I") {
            setSolveResult({ error: "Análise de Malhas não suporta Fontes de Corrente diretamente sem Supermesh." });
            return null;
        }

        // Matriz [A]
        A[i][i] += R;
        for (let j = 0; j < m; j++) {
          if (i === j) continue;
          const other = resistiveMeshes[j];
          if (other.elementIds.includes(el.id) && el.type === "R") {
            // Malhas vizinhas subtraem na diagonal correspondente
            A[i][j] -= R;
          }
        }

        // --- Lógica KVL para Fontes V (Conv. de Sinais Interna: Subida -> -V, Queda -> +V) ---
        if (el.type === "V") {
            // Definição da Fonte: el.a é NEGATIVO (-), el.b é POSITIVO (+)
            
            // Caso 1: A malha percorre no MESMO sentido da fonte (Subida: do - para o +)
            // A subida de tensão resulta em sinal NEGATIVO no vetor B (Convenção solicitada)
            if (el.a === a && el.b === b) {
                B[i] -= el.value;
            }
            // Caso 2: A malha percorre no sentido OPOSTO à fonte (Queda: do + para o -)
            // A queda de tensão resulta em sinal POSITIVO no vetor B (Convenção solicitada)
            else if (el.b === a && el.a === b) {
                B[i] += el.value;
            }
        }
      }
    }

    // >>> CORREÇÃO FINAL: INVERSÃO DO VETOR B POR -1 <<<
    // Se o vetor B calculado (e.g., [5, 5]) precisa ser [-5, -5],
    // inverte-se o sinal de todo o vetor para a convenção final A*i = -B.
    for (let i = 0; i < m; i++) {
        B[i] = -B[i]; 
    }
    
    try {
      const A_mat = math.matrix(A);
      const B_vec = math.matrix(B);
      const X = math.lusolve(A_mat, B_vec);
      const sol = X._data.map((r) => Number(r[0]));

      const results = resistiveMeshes.reduce((acc, mesh, idx) => {
          acc[mesh.id] = sol[idx];
          return acc;
      }, {});

      setSolveResult({ 
          currents: results,
          matrixA: A,
          vectorB: B
      });
      setMeshes(prev => prev.map((m) => {
          if (m.id in results) {
              return { ...m, current: results[m.id] };
          }
          return m;
      }));
      return sol;
    } catch (err) {
      console.error(err);
      setSolveResult({ error: "Erro ao resolver o sistema: " + err.message });
      return null;
    }
  }, [meshes, elements]);


  /* ---------- Small UI actions ---------- */
  const clearAll = () => {
    if (!window.confirm("Tem certeza que deseja limpar todo o circuito?")) return;
    setPoints([]);
    setElements([]);
    setMeshes([]);
    setSolveResult(null);
    setSelected({ kind: null, id: null });
    counterRef.current = 1;
  };

  const demoCircuit = () => {
    setPoints([]);
    setElements([]);
    setMeshes([]);
    setSolveResult(null);
    counterRef.current = 1;
    
    // Malha 1 (P1-P2-P5-P6-P1)
    // Malha 2 (P2-P3-P4-P5-P2)
    const p1 = { id: "P1", x: 200, y: 200 };
    const p2 = { id: "P2", x: 400, y: 200 };
    const p3 = { id: "P3", x: 600, y: 200 };
    const p4 = { id: "P4", x: 600, y: 400 };
    const p5 = { id: "P5", x: 400, y: 400 };
    const p6 = { id: "P6", x: 200, y: 400 };
    setPoints([p1, p2, p3, p4, p5, p6]);

    // Fonte de 10V na esquerda (subindo de P6(-) para P1(+))
    const e1 = { id: "E1", type: "V", a: p6.id, b: p1.id, value: 10 }; 
    const e2 = { id: "E2", type: "R", a: p1.id, b: p2.id, value: 5 };
    const e3 = { id: "E3", type: "R", a: p2.id, b: p3.id, value: 10 };
    // Fonte de 5V na direita (descendo, mas configurada como P4(-) para P3(+))
    const e4 = { id: "E4", type: "V", a: p4.id, b: p3.id, value: 5 }; 
    const e5 = { id: "E5", type: "R", a: p3.id, b: p4.id, value: 5 }; // Ajuste a ordem aqui para fechar o loop 
    const e6 = { id: "E6", type: "R", a: p4.id, b: p5.id, value: 5 };
    const e7 = { id: "E7", type: "R", a: p5.id, b: p6.id, value: 10 };
    // Resistor mútuo
    const e8 = { id: "E8", type: "R", a: p2.id, b: p5.id, value: 2 };
    
    setElements([e1, e2, e3, e4, e6, e7, e8]);
  };

  const exportJson = () => {
    const data = { points, elements, meshes, solveResult };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "circuit.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = (file) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        if (data.points) setPoints(data.points);
        if (data.elements) setElements(data.elements);
        if (data.solveResult) setSolveResult(data.solveResult);
      } catch (err) {
        alert("Arquivo inválido");
      }
    };
    reader.readAsText(file);
  };

  const selectedElement = selected.kind === "element" ? elements.find(e => e.id === selected.id) : null;
  
  /* ---------- UI render ---------- */
  return (
    <div style={{ display: "flex", height: "100vh", background: "#071426", color: "#e6eef6", fontFamily: "Inter, Arial, sans-serif", flexDirection: "column" }}>
      {/* Top Bar */}
      <header style={{ padding: '8px 16px', borderBottom: "1px solid rgba(255,255,255,0.04)", display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h1 style={{ margin: 0, fontSize: '1.2em' }}>Desmalha — Editor</h1>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={demoCircuit} style={{ padding: '6px 12px', borderRadius: 6, background: "#065f46", border: 'none', color: '#fff', cursor: 'pointer' }}>Demo</button>
            <button onClick={exportJson} style={{ padding: '6px 12px', borderRadius: 6, background: "#0b1220", border: "1px solid rgba(255,255,255,0.04)", color: '#fff', cursor: 'pointer' }}>Export</button>
            <input type="file" accept=".json,application/json" onChange={(e) => importJson(e.target.files[0])} style={{ padding: '6px 12px', background: "#0b1220", borderRadius: 6, border: "1px solid rgba(255,255,255,0.04)", color: '#fff', cursor: 'pointer' }} />
            <button onClick={clearAll} style={{ padding: '6px 12px', borderRadius: 6, background: "#dc2626", border: 'none', color: '#fff', cursor: 'pointer' }}>Limpar Tudo</button>
          </div>
      </header>

      {/* Main Content Area: Sidebar + Canvas */}
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        {/* Sidebar */}
        <aside style={{ width: 320, padding: 16, borderRight: "1px solid rgba(255,255,255,0.04)", boxSizing: "border-box", overflowY: 'auto', flexShrink: 0 }}>
          
          {/* Tools */}
          <div style={{ marginTop: 0, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <button style={{ padding: 8, borderRadius: 6, background: tool === "select" ? "#0f1724" : "#071426", border: "1px solid rgba(255,255,255,0.04)" }} onClick={() => { setTool("select"); setPlacement(null); }}>
              Selecione
            </button>
            <button style={{ padding: 8, borderRadius: 6, background: tool === "point" ? "#0f1724" : "#071426", border: "1px solid rgba(255,255,255,0.04)" }} onClick={() => { setTool("point"); setPlacement(null); }}>
              Ponto
            </button>
            <button style={{ padding: 8, borderRadius: 6, background: tool === "resistor" ? "#0f1724" : "#071426", border: "1px solid rgba(255,255,255,0.04)" }} onClick={() => { setTool("resistor"); setPlacement(null); }}>
              Resistor
            </button>
            <button style={{ padding: 8, borderRadius: 6, background: tool === "vsource" ? "#0f1724" : "#071426", border: "1px solid rgba(255,255,255,0.04)" }} onClick={() => { setTool("vsource"); setPlacement(null); }}>
              Fonte V
            </button>
            <button style={{ padding: 8, borderRadius: 6, background: tool === "isource" ? "#0f1724" : "#071426", border: "1px solid rgba(255,255,255,0.04)" }} onClick={() => { setTool("isource"); setPlacement(null); }}>
              Fonte I
            </button>
            <button style={{ padding: 8, borderRadius: 6, background: tool === "wire" ? "#0f1724" : "#071426", border: "1px solid rgba(255,255,255,0.04)" }} onClick={() => { setTool("wire"); setPlacement(null); }}>
              Fio (Conexão)
            </button>
            
            <button style={{ gridColumn: 'span 2', padding: 10, borderRadius: 6, background: "#0b1220", color: "#fff", border: "1px solid rgba(255,255,255,0.04)" }} onClick={() => { solveMeshes(); }}>
              Resolver Malhas
            </button>
          </div>

          <div style={{ marginTop: 14 }}>
            <div style={{ fontSize: 13, color: "#94a3b8", marginBottom: 6 }}>Informações do Circuito</div>
            <div style={{ fontSize: 13 }}>Pontos: {points.length} • Elementos: {elements.length} • Malhas: {meshes.length}</div>
          </div>

          {/* Selection Panel */}
          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 13, color: "#94a3b8" }}>Seleção</div>
            <div style={{ marginTop: 6 }}>
              {selected.kind ? (
                <div style={{ padding: 8, borderRadius: 6, background: "#071026", border: "1px solid rgba(255,255,255,0.04)" }}>
                  <div style={{ fontSize: 13 }}>{selected.kind.toUpperCase()}: {selected.id}</div>
                  {selected.kind === "element" && selectedElement && (
                    <div style={{ marginTop: 8 }}>
                      {selectedElement.type !== 'W' && (
                        <>
                          <label style={{ fontSize: 12 }}>Valor</label>
                          <input 
                            type="number"
                            style={{ width: "100%", padding: 6, borderRadius: 6, marginTop: 6, background: '#1e293b', border: '1px solid #334155', color: '#fff' }} 
                            value={selectedElement.value || 0} 
                            onChange={(ev) => {
                              const v = Number(ev.target.value);
                              setElements(prev => prev.map(el => el.id === selected.id ? { ...el, value: v } : el));
                            }} 
                            min={0}
                          />
                        </>
                      )}
                      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                        <button 
                          style={{ flex: 1, padding: 8, borderRadius: 6, background: "#dc2626", border: 'none', color: '#fff', cursor: 'pointer' }} 
                          onClick={() => {
                            if (!window.confirm("Remover elemento?")) return;
                            removeElementById(selected.id);
                            setSelected({ kind: null, id: null });
                          }}>
                          Remover Elemento
                        </button>
                      </div>
                    </div>
                  )}
                  {selected.kind === "point" && (
                    <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                      <button 
                        style={{ flex: 1, padding: 8, borderRadius: 6, background: "#dc2626", border: 'none', color: '#fff', cursor: 'pointer' }} 
                        onClick={() => {
                          const pid = selected.id;
                          setPoints(prev => prev.filter(p => p.id !== pid));
                          setElements(prev => prev.filter(el => el.a !== pid && el.b !== pid)); 
                          setSelected({ kind: null, id: null });
                        }}>
                        Remover Ponto
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "#94a3b8" }}>Nenhuma seleção</div>
              )}
            </div>
          </div>
          
          {/* Results Panel */}
          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 14, color: "#94a3b8", fontWeight: 'bold' }}>⚡ Resultados da Análise de Malha</div>
            <div style={{ marginTop: 8, padding: 10, borderRadius: 6, background: "#0b1220", border: "1px solid rgba(255,255,255,0.04)" }}>
              {solveResult ? (
                solveResult.error ? (
                  <div style={{ color: '#ef4444', fontSize: 13 }}>Erro: {solveResult.error}</div>
                ) : (
                  <>
                      {/* Matriz de Resistências [A] */}
                      <div style={{ marginBottom: 10, border: '1px solid #334155', padding: 8, borderRadius: 4, overflowX: 'auto' }}>
                          <div style={{ fontSize: 13, color: '#94a3b8', marginBottom: 4 }}>Matriz de Resistências [A] (em Ω):</div>
                          <div style={{ fontSize: 16, fontWeight: 'bold', fontFamily: 'monospace', color: '#facc15' }}>
                              {solveResult.matrixA.map((row, rIdx) => (
                                  <div key={rIdx} style={{ whiteSpace: 'pre' }}>
                                      [{row.map(val => val.toFixed(2).padStart(5)).join(', ')}]
                                  </div>
                              ))}
                          </div>
                      </div>
                      
                      {/* Vetor de Fontes [B] */}
                      <div style={{ marginBottom: 15, border: '1px solid #334155', padding: 8, borderRadius: 4 }}>
                          <div style={{ fontSize: 13, color: '#94a3b8', marginBottom: 4 }}>Vetor de Fontes [B] (V, Conv. Final A*i = -B):</div>
                          <div style={{ fontSize: 16, fontWeight: 'bold', fontFamily: 'monospace', color: '#60a5fa' }}>
                              {solveResult.vectorB.map((val, vIdx) => (
                                  <div key={vIdx} style={{ whiteSpace: 'pre' }}>
                                      [{val.toFixed(2).padStart(5)}]
                                  </div>
                              ))}
                          </div>
                      </div>

                      {/* Correntes Calculadas */}
                      <div style={{ fontSize: 14, color: "#94a3b8", fontWeight: 'bold', borderTop: '1px solid #334155', paddingTop: 8, marginTop: 10 }}>Correntes Calculadas:</div>
                      {meshes.filter(m => m.current !== null).map((mesh, index) => (
                          <div key={mesh.id} style={{ fontSize: 14, marginBottom: 4, color: '#e6eef6' }}>
                              i{index + 1}: {mesh.current.toFixed(6)} A 
                              <span style={{ color: mesh.current >= 0 ? '#10b981' : '#ef4444', marginLeft: 8 }}>
                                  ({mesh.current >= 0 ? 'Sentido Horário' : 'Sentido Anti-horário'})
                              </span>
                          </div>
                      ))}
                  </>
                )
              ) : (
                <div style={{ fontSize: 12, color: "#94a3b8" }}>Clique em "Resolver Malhas" para calcular as correntes.</div>
              )}
            </div>
          </div>
          
        </aside>

        {/* Canvas area */}
        <main style={{ flex: 1, padding: 16, boxSizing: "border-box" }}>
          <div style={{ marginBottom: 8, display: "flex", gap: 8, alignItems: "center" }}>
            <div style={{ color: "#94a3b8" }}>Ferramenta Atual:</div>
            <div style={{ padding: "6px 10px", background: "#041524", borderRadius: 6 }}>
              {tool.toUpperCase()}{placement && placement.firstId ? " — 1º ponto selecionado" : ""}
            </div>
          </div>

          <div style={{ background: "#02111a", borderRadius: 8, overflow: "hidden", height: "calc(100% - 40px)" }}>
            <canvas
              ref={canvasRef}
              width={canvasWidth}
              height={canvasHeight}
              onClick={onCanvasClick}
              style={{ display: "block", width: "100%", height: "100%", cursor: tool === "select" ? "default" : "crosshair" }}
            />
          </div>
        </main>
      </div>
    </div>
  );
}