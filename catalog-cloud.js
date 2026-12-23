const endpoint = "/.netlify/functions/catalog?key=",
  uuid = () => crypto.randomUUID();
let head,
  dirty = false,
  busy = false,
  timer,
  library = new Map(),
  page = 0;
function statusText(s) {
  $("status").textContent = s;
}
async function api(key, body) {
  const res = await fetch(
    endpoint + key,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "X-Catalog": "1",
            "Content-Type": body.type || "application/json",
          },
          body,
        },
  );
  if (!res.ok) throw Error(await res.json().catch(() => res.statusText));
  return res.json();
}
async function pool(list, fn) {
  let index = 0,
    out = [];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (index < list.length) {
        let n = index++;
        out[n] = await fn(list[n]);
      }
    }),
  );
  return out;
}
function split(d) {
  const options = [],
    assignments = [],
    variants = [];
  for (const { rooms, variants: children = [], ...i } of d.items) {
    options.push(i);
    assignments.push([i.id, rooms]);
    children.forEach((v, order) => variants.push([i.id, order, v]));
  }
  return {
    options,
    assignments,
    variants,
    groups: d.groups.map((id) => d.entities[id]),
    rooms: d.rooms.map((id) => d.entities[id]),
    categories: d.categories,
    rules: d.rules,
    settings: [d.groupDisplay],
  };
}
async function loadVersion(version) {
  const parts = {
    options: [],
    assignments: [],
    variants: [],
    groups: [],
    rooms: [],
    rules: [],
    categories: [],
    settings: [],
  };
  const arrays = await pool(version.keys, (k) => api(k));
  arrays.forEach((a, n) => parts[version.keys[n].split("/")[0]].push(...a));
  const byId = new Map(parts.options.map((i) => [i.id, i]));
  for (const [id, rooms] of parts.assignments) byId.get(id).rooms = rooms;
  for (const [id, n, v] of parts.variants)
    (byId.get(id).variants ??= [])[n] = v;
  return {
    schema: 2,
    items: parts.options,
    entities: Object.fromEntries(
      [...parts.groups, ...parts.rooms].map((e) => [e.id, e]),
    ),
    groups: parts.groups.map((e) => e.id),
    rooms: parts.rooms.map((e) => e.id),
    rules: parts.rules,
    categories: parts.categories,
    groupDisplay: parts.settings[0],
  };
}
function save() {
  dirty = true;
  statusText("Unsaved changes");
  clearTimeout(timer);
  timer = setTimeout(flush, 500);
}
async function flush() {
  if (!dirty || busy || !head) return;
  busy = true;
  dirty = false;
  statusText("Saving…");
  try {
    const blocks = [],
      known = new Set(head.keys);
    for (const [type, rows] of Object.entries(split(db))) {
      let batch = [],
        size = 0;
      for (const row of rows) {
        let length = JSON.stringify(row).length + 1;
        if (length > 850000) throw Error("Record too large");
        if (size + length > 850000 || batch.length >= 500) {
          blocks.push([type, JSON.stringify(batch)]);
          batch = [];
          size = 0;
        }
        batch.push(row);
        size += length;
      }
      if (batch.length) blocks.push([type, JSON.stringify(batch)]);
    }
    const keys = await pool(blocks, async ([type, raw]) => {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(raw),
      );
      const key =
        type +
        "/" +
        Array.from(new Uint8Array(digest), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
      if (!known.has(key)) await api(key, raw);
      return key;
    });
    head = await api("head", JSON.stringify({ revision: head.revision, keys }));
    busy = false;
    if (dirty) return flush();
    statusText("All changes saved");
  } catch (e) {
    busy = false;
    dirty = true;
    clearTimeout(timer);
    statusText("Save failed · " + e.message);
    $("retry").hidden = false;
  }
}
window.onbeforeunload = (e) => {
  if (dirty || busy || uploading) {
    e.preventDefault();
    e.returnValue = true;
  }
};
function entity(d, type, name) {
  const id = uuid();
  d[type].push(id);
  d.entities[id] = { id, name, rooms: [] };
  return id;
}
const label = (id) => db.entities[id]?.name ?? id;
function migrate(d) {
  if (![d.groups, d.rooms, d.items, d.rules].every(Array.isArray))
    throw Error("Invalid backup");
  if (!d.schema) {
    const legacy = d.groupDisplay || {},
      groups = d.groups,
      rooms = d.rooms;
    Object.assign(d, {
      schema: 2,
      groups: [],
      rooms: [],
      entities: {},
      groupDisplay: {},
      categories: [],
    });
    const ids = new Set(d.items.map((i) => i.id));
    const map = (type, names) =>
      new Map(names.map((n) => [n, entity(d, type, n)]));
    const gs = map("groups", groups),
      rs = map("rooms", rooms);
    for (const [name, id] of gs)
      if (Object.hasOwn(legacy, name)) d.groupDisplay[id] = legacy[name];
    for (const i of d.items) {
      if (i.group && !gs.has(i.group))
        gs.set(i.group, entity(d, "groups", i.group));
      i.group = gs.get(i.group) || null;
      i.rooms = i.rooms.map((n) => {
        if (!rs.has(n)) rs.set(n, entity(d, "rooms", n));
        return rs.get(n);
      });
      for (const v of i.variants || []) v.id ??= uuid();
    }
    for (const r of d.rules) {
      r.id = uuid();
      for (const k of ["source", "target"])
        if (!ids.has(r[k]) && gs.has(r[k])) r[k] = gs.get(r[k]);
    }
  }
  for (const x of [
    ...Object.values(d.entities),
    ...d.items.flatMap((i) => [i, ...(i.variants || [])]),
  ]) {
    if (
      x.gallery !== undefined &&
      (!Array.isArray(x.gallery) ||
        (x.gallery.length && !x.image) ||
        x.gallery.some((v) => typeof v?.image !== "string" || !v.image))
    )
      throw Error("Invalid image gallery");
  }
  const seen = new Set();
  if (d.schema !== 2 || !Array.isArray(d.categories) || !d.groupDisplay)
    throw Error("Unsupported schema");
  for (const id of [...d.groups, ...d.rooms])
    if (
      typeof d.entities[id]?.name !== "string" ||
      !Array.isArray(d.entities[id].rooms)
    )
      throw Error("Invalid group or room");
  for (const i of d.items) {
    const key = optionKey(i.id);
    if (
      typeof i.id !== "string" ||
      !key ||
      seen.has(key) ||
      typeof i.name !== "string" ||
      !Array.isArray(i.rooms) ||
      i.rooms.some((r) => !d.rooms.includes(r)) ||
      (i.group && !d.groups.includes(i.group)) ||
      !Array.isArray(i.variants ?? [])
    )
      throw Error("Invalid or duplicate option " + key);
    seen.add(key);
    for (const v of i.variants || [])
      if (typeof v.name !== "string" || !v.id) throw Error("Invalid variant");
  }
  for (const r of d.rules)
    if (!r?.source || !r.target || !r.action) throw Error("Invalid rule");
  return d;
}
async function start() {
  try {
    library = new Map(
      (await (await fetch("/catalog-images.json")).json()).map((n) => [
        optionKey(n),
        n,
      ]),
    );
    head = await api("head");
    db = head.keys.length ? await loadVersion(head) : migrate(db);
    render();
    statusText("All changes saved");
    document.querySelector(".toolbar").inert = false;
  } catch (e) {
    statusText("Load failed");
    $("content").innerHTML =
      "<h2>Open the catalog</h2><p>" +
      esc(e.message) +
      '</p><a href="/" target="_blank">Sign in to Studio Hub</a> <button onclick="location.reload()">Reload</button>';
  }
}
function photo(x, parent = x) {
  const id = x.image || parent.image || db.entities[parent.group]?.image;
  if (id) return endpoint + "thumb/" + encodeURIComponent(id);
  const jpg = library.get(optionKey(parent.id));
  return jpg ? "/images/" + encodeURIComponent(jpg) + ".jpg" : "";
}
let uploading = false;
async function readVariantImage(f) {
  if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size > 20000000)
    throw Error("Use JPEG, PNG or WebP under 20 MB");
  const im = await createImageBitmap(f),
    c = document.createElement("canvas"),
    scale = Math.min(1, 2048 / Math.max(im.width, im.height));
  c.width = Math.max(1, im.width * scale);
  c.height = Math.max(1, im.height * scale);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(im, 0, 0, c.width, c.height);
  im.close();
  const blob = await new Promise((done) => c.toBlob(done, "image/jpeg", 0.92));
  return api("image", blob);
}
function thumbnail(el, x, parent = x) {
  const src = photo(x, parent);
  if (src)
    el.innerHTML =
      '<img loading="lazy" class="thumb" alt="" src="' + esc(src) + '">';
  el.title = "Manage images";
  if (x.gallery?.length) {
    el.style.position = "relative";
    const count = document.createElement("small");
    count.style.cssText =
      "position:absolute;bottom:0;right:0;background:#182333;color:white;font:11px sans-serif;padding:2px 5px;border-radius:4px";
    count.textContent = 1 + x.gallery.length;
    el.append(count);
  }
  el.onclick = (e) => {
    e.stopPropagation();
    imageDialog(x, parent);
  };
  el.ondragover = (e) => {
    if (e.dataTransfer.types.includes("Files")) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  el.ondrop = (e) => {
    if (e.dataTransfer.files.length) {
      e.preventDefault();
      e.stopPropagation();
      imageDialog(x, parent);
      $("pic").files = e.dataTransfer.files;
    }
  };
}
function gallery(x, parent, selectedIndex = 0) {
  const ids = [x.image, ...(x.gallery || []).map((v) => v.image)].filter(
    Boolean,
  );
  const index = Math.max(0, Math.min(selectedIndex, ids.length - 1));
  const current = ids[index];
  const preview = current
    ? endpoint + "image/" + encodeURIComponent(current)
    : photo(x, parent).replace("key=thumb/", "key=image/");
  const accept = "image/jpeg,image/png,image/webp";
  modal(`<div id="gallery">
 <style>
 #gallery h2{margin:0 0 8px;overflow-wrap:anywhere}
 #gallery .viewer{display:grid;place-items:center;background:#f3f5f7;border-radius:8px;min-height:96px}
 #gallery .viewer img{display:block;width:100%;height:32vh;object-fit:contain}
 #gallery nav{display:flex;overflow:auto;gap:8px;padding:10px 2px}
 #gallery nav button{flex:none;padding:4px;border:2px solid transparent}
 #gallery nav button[aria-pressed=true]{border-color:#136982;background:#eaf6fa}
 #gallery nav img{display:block;object-fit:cover;width:72px;height:58px;margin-bottom:4px}
 #gallery .actions{display:flex;gap:5px;flex-wrap:wrap}
 #gallery .drop{display:block;border:1px dashed #8297aa;padding:14px;margin-top:16px;border-radius:8px}
 #gallery input{max-width:100%}
 </style>
 <h2>${esc(x.name)}</h2>
 <p class="muted">${ids.length ? "Image " + (index + 1) + " of " + ids.length + " · Drag thumbnails to reorder. The first image is primary." : preview ? "Fallback image · Upload to give this item its own gallery." : "Add one or more images below."}</p>
 <div class="viewer">${preview ? '<a href="' + esc(preview) + '" target="_blank" rel="noopener" title="Open full size"><img alt="Open full size" src="' + esc(preview) + '"></a>' : "No image yet"}</div>
 <nav></nav>
 <div class="actions"></div>
 <label class="drop">Add images · Drop here or choose files
 <input id="pic" type="file" multiple accept="${accept}"></label>
 <input id="replacement" hidden type="file" accept="${accept}">
 <p id="notice" role="status"></p>
 <footer><button id="done">Done</button><button class="primary" id="sendPic">Add images</button></footer></div>`);
  const dialog = $("dialog");
  dialog.oncancel = (e) => {
    if (uploading) e.preventDefault();
  };
  $("done").onclick = closeModal;
  function storeImages(next, focus) {
    change(() => {
      x.image = next[0] || "";
      x.gallery = next.slice(1).map((image) => ({ image }));
    });
    gallery(x, parent, focus);
  }
  function move(from, to) {
    const next = ids.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    storeImages(next, to);
  }
  let dragIndex = null;
  const strip = dialog.querySelector("nav");
  ids.forEach((id, n) => {
    const b = document.createElement("button");
    b.setAttribute("aria-pressed", n === index);
    b.innerHTML =
      '<img draggable="false" loading="lazy" alt="" src="' +
      endpoint +
      "thumb/" +
      encodeURIComponent(id) +
      '">' +
      (n ? n + 1 : "Primary");
    b.draggable = true;
    b.onclick = () => gallery(x, parent, n);
    b.ondragstart = (e) => {
      dragIndex = n;
      e.dataTransfer.setData("text/plain", String(n));
    };
    b.ondragover = (e) => {
      if (dragIndex !== null) e.preventDefault();
    };
    b.ondragend = () => (dragIndex = null);
    b.ondrop = (e) => {
      e.preventDefault();
      if (dragIndex !== null && dragIndex !== n) move(dragIndex, n);
    };
    strip.append(b);
  });
  if (current) {
    strip.children[index].scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
    for (const [title, fn, disabled] of [
      ["Make primary", () => move(index, 0), !index],
      ["←", () => move(index, index - 1), !index],
      ["→", () => move(index, index + 1), index === ids.length - 1],
      ["Replace", () => $("replacement").click()],
      [
        "Remove",
        () => {
          if (confirm("Remove this image from this gallery?"))
            storeImages(
              ids.filter((_, n) => n !== index),
              index,
            );
        },
      ],
    ]) {
      const b = document.createElement("button");
      b.textContent = title;
      b.onclick = fn;
      b.disabled = !!disabled;
      dialog.querySelector(".actions").append(b);
    }
  }
  async function uploadFiles(files, replace = false) {
    if (!files.length) {
      $("notice").textContent = "Choose images first.";
      return;
    }
    const next = ids.slice(),
      errors = [];
    uploading = true;
    dialog.inert = true;
    try {
      for (const [n, file] of files.entries()) {
        $("notice").textContent =
          "Uploading " + (n + 1) + " of " + files.length;
        try {
          const id = await readVariantImage(file);
          if (next.includes(id)) throw Error("Already in this gallery");
          if (replace) next[index] = id;
          else next.push(id);
        } catch (e) {
          errors.push(file.name + " — " + e.message);
        }
      }
    } finally {
      uploading = false;
      dialog.inert = false;
    }
    if (next.some((v, n) => ids[n] !== v))
      storeImages(next, replace ? index : ids.length);
    $("notice").textContent = errors.join(" · ");
  }
  $("sendPic").onclick = () => uploadFiles([...$("pic").files]);
  $("replacement").onchange = (e) => uploadFiles([...e.target.files], true);
  const drop = dialog.querySelector(".drop");
  drop.ondragover = (e) => e.preventDefault();
  drop.ondrop = (e) => {
    e.preventDefault();
    $("pic").files = e.dataTransfer.files;
  };
}

function imageDialog(x, parent = x) {
  if (x) return gallery(x, parent);
  const src = x && photo(x, parent);
  modal(
    "<h2>" +
      esc(x ? x.name : "Match files by option number") +
      "</h2>" +
      (src
        ? '<img style="max-width:100%;max-height:45vh" src="' +
          esc(src.replace("key=thumb/", "key=image/")) +
          '">'
        : "") +
      '<input type=file id=pic accept="image/jpeg,image/png,image/webp" ' +
      (x ? "" : "multiple") +
      '><footer><button onclick="closeModal()">Cancel</button><button id=removePhoto>Remove image</button><button id=sendPic class=primary>Upload</button></footer>',
  );
  $("removePhoto").hidden = !x?.image;
  $("removePhoto").onclick = () => {
    closeModal();
    change(() => (x.image = ""));
  };
  $("sendPic").onclick = async () => {
    const files = [...$("pic").files],
      updates = [],
      errors = [];
    if (!files.length) return;
    uploading = true;
    $("dialog").inert = true;
    for (const [n, f] of files.entries()) {
      $("sendPic").textContent = n + 1 + " / " + files.length;
      try {
        const target =
          x ||
          db.items.find(
            (i) =>
              optionKey(i.id) === optionKey(f.name.replace(/\.[^.]+$/, "")),
          );
        if (!target) throw Error("No matching number");
        updates.push([target, await readVariantImage(f)]);
      } catch (e) {
        errors.push(f.name + " — " + e.message);
      }
    }
    uploading = false;
    $("dialog").inert = false;
    closeModal();
    if (updates.length)
      change(() => updates.forEach(([t, id]) => (t.image = id)));
    if (errors.length) alert(errors.join("\n"));
  };
}
function pictures(d) {
  return [
    ...Object.values(d.entities),
    ...d.items.flatMap((i) => [i, ...(i.variants || [])]),
  ]
    .flatMap((x) => [x, ...(x.gallery || [])])
    .filter((x) => x.image);
}
async function backup() {
  const d = structuredClone(db),
    files = new Map();
  try {
    for (const x of pictures(d)) {
      if (!files.has(x.image)) {
        const res = await fetch(endpoint + "image/" + x.image);
        if (!res.ok) throw Error("Image unavailable");
        const blob = await res.blob();
        files.set(
          x.image,
          await new Promise((ok, no) => {
            const reader = new FileReader();
            reader.onload = () => ok(reader.result);
            reader.onerror = no;
            reader.readAsDataURL(blob);
          }),
        );
      }
      x.image = files.get(x.image);
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(d)]));
    a.download = "catalog.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  } catch (e) {
    alert("Backup failed — " + e.message);
  }
}
function summary(d) {
  return (
    d.items.length +
    " options, " +
    d.groups.length +
    " groups, " +
    d.rooms.length +
    " rooms, " +
    d.rules.length +
    " rules, " +
    d.items.reduce((s, i) => s + (i.variants?.length || 0), 0) +
    " variants, " +
    pictures(d).length +
    " image references"
  );
}
async function restore(d) {
  migrate(d);
  if (
    !confirm(
      "Preview — " +
        summary(d) +
        "\nReplace the current catalog (" +
        summary(db) +
        ")?",
    )
  )
    return;
  const files = new Map();
  uploading = true;
  modal("<p id=progress>Checking images…</p>");
  try {
    for (const [n, x] of pictures(d).entries()) {
      $("progress").textContent = "Image " + (n + 1);
      if (!files.has(x.image)) {
        if (/^data:image\/(png|webp|jpeg);base64,/i.test(x.image))
          files.set(
            x.image,
            await readVariantImage(await (await fetch(x.image)).blob()),
          );
        else if (/^[0-9a-f]{64}$/.test(x.image)) files.set(x.image, x.image);
        else throw Error("Unsupported image");
      }
      x.image = files.get(x.image);
    }
    selected.clear();
    filter = "all";
    page = 0;
    change(() => (db = d));
    alert("Loaded for saving — " + summary(d));
  } finally {
    uploading = false;
    closeModal();
  }
}
$("restore").onchange = async (e) => {
  try {
    await restore(
      JSON.parse(await e.target.files[0].text(), (k, v) => {
        if (
          [
            "__proto__",
            "constructor",
            "prototype",
            "price",
            "pricing",
          ].includes(k)
        )
          throw Error("Unsupported field");
        return v;
      }),
    );
  } catch (err) {
    alert(err.message);
  }
  e.target.value = "";
};
function roomsFor(i) {
  return i.override || i.rooms.length
    ? i.rooms
    : db.entities[i.group]?.rooms || [];
}
function related(i) {
  return db.rules.filter(
    (r) =>
      [i.id, i.group].includes(r.source) ||
      [i.id, i.group].includes(r.target) ||
      r.steps?.some((x) => x === i.id || x === i.group),
  );
}
function selectList(id, values, current) {
  return (
    '<select id="' +
    id +
    '">' +
    values
      .map(
        (v) =>
          '<option value="' +
          esc(v) +
          '" ' +
          (v === current ? "selected" : "") +
          ">" +
          esc(label(v)) +
          "</option>",
      )
      .join("") +
    "</select>"
  );
}
const scopes = ["Per room", "Whole home", "Designated rooms"];
function configure(type, id) {
  const list = db[type],
    x = db.entities[id],
    g = type === "groups";
  modal(
    "<h2>Edit " +
      (g ? "group" : "room") +
      '</h2><input id=rename type=text value="' +
      esc(x.name) +
      '"> Position <input id=position type=number min=1 max="' +
      list.length +
      '" value="' +
      (list.indexOf(id) + 1) +
      '">' +
      (g
        ? "<p>Default rooms</p><div class=roomgrid>" +
          db.rooms
            .map(
              (r) =>
                '<label><input type=checkbox value="' +
                esc(r) +
                '" ' +
                (x.rooms.includes(r) ? "checked" : "") +
                ">" +
                esc(label(r)) +
                "</label>",
            )
            .join("") +
          "</div><button id=groupPhoto>Group image</button>" +
          selectList("selection", scopes, x.scope) +
          "<button id=deleteGroup>Delete group</button>"
        : "") +
      '<footer><button onclick="closeModal()">Cancel</button><button class=primary id=apply>Save</button></footer>',
  );
  if (g) {
    $("groupPhoto").onclick = () => imageDialog(x);
    $("deleteGroup").onclick = () => {
      if (
        db.rules.some((r) =>
          [r.source, r.target, ...(r.steps || [])].includes(id),
        )
      )
        return alert("Edit or delete referencing rules first.");
      if (!confirm("Ungroup all members and delete this group?")) return;
      closeModal();
      change(() => {
        for (const i of db.items)
          if (i.group === id) {
            i.rooms = roomsFor(i);
            i.group = null;
          }
        list.splice(list.indexOf(id), 1);
        delete db.entities[id];
        delete db.groupDisplay[id];
        filter = "all";
      });
    };
  }
  $("apply").onclick = () => {
    const name = $("rename").value.trim();
    if (!name || list.some((k) => k !== id && label(k) === name))
      return alert("Choose a unique name");
    closeModal();
    change(() => {
      x.name = name;
      list.splice(list.indexOf(id), 1);
      list.splice(Math.max(0, +$("position").value - 1), 0, id);
      if (g) {
        x.scope = $("selection").value;
        x.rooms = [...$("dialog").querySelectorAll("input:checked")].map(
          (e) => e.value,
        );
      }
    });
  };
}
function bulk(items = db.items.filter((i) => selected.has(i.id))) {
  if (!items.length) return alert("Select options first");
  const x = items.length === 1 ? items[0] : {};
  modal(
    "<h2>Configure " +
      items.length +
      " option(s)</h2><p>Status</p>" +
      selectList(
        "review",
        ["Keep", "Needs review", "Reviewed", "Configured"],
        x.review,
      ) +
      "<p>Selection</p>" +
      selectList("selection", ["Keep", "Group default", ...scopes], x.scope) +
      '<p>Display category</p><input type=text list=cats id=category placeholder="Leave unchanged" value="' +
      esc(x.category || "") +
      '"><datalist id=cats>' +
      db.categories.map((c) => "<option>" + esc(c) + "</option>").join("") +
      '</datalist><p><label><input id=inherit type=checkbox> Use group rooms</label></p><footer><button onclick="closeModal()">Cancel</button><button id=apply class=primary>Apply</button></footer>',
  );
  $("apply").onclick = () => {
    closeModal();
    change(() => {
      const category = $("category").value.trim();
      if (category && !db.categories.includes(category))
        db.categories.push(category);
      for (const i of items) {
        if (category) i.category = category;
        if ($("inherit").checked) {
          i.rooms = [];
          i.override = false;
        }
        if ($("review").value !== "Keep") i.review = $("review").value;
        if ($("selection").value !== "Keep") i.scope = $("selection").value;
      }
    });
  };
}
function issue(r, rules) {
  if (r.enabled === false) return "";
  const active = rules.filter(
    (x) =>
      x !== r &&
      x.enabled !== false &&
      x.scope === r.scope &&
      x.condition === r.condition,
  );
  if (
    active.some(
      (x) =>
        x.source === r.source &&
        x.target === r.target &&
        [x.action, r.action].includes("Require") &&
        [x.action, r.action].some((a) =>
          ["Exclude", "Unavailable", "Hide"].includes(a),
        ),
    )
  )
    return "Contradictory rule";
  if (r.action === "Require") {
    const todo = [r.target],
      seen = new Set();
    while (todo.length) {
      let id = todo.pop();
      if (id === r.source) return "Circular requirement";
      if (seen.has(id)) continue;
      seen.add(id);
      for (const x of active)
        if (x.action === "Require" && x.source === id) todo.push(x.target);
    }
  }
  return "";
}
function ruleDialog(id, old) {
  const opts = [...db.groups, ...db.items.map((i) => i.id)];
  if (!opts.length) return alert("Import options first");
  modal(
    "<h2>Dependency rule</h2>IF " +
      selectList("source", opts, old?.source || id) +
      selectList(
        "condition",
        ["is selected", "is not selected"],
        old?.condition,
      ) +
      "<p>THEN</p>" +
      selectList(
        "action",
        [
          "Exclude",
          "Require",
          "Available only",
          "Unavailable",
          "Required selection",
          "Hide",
          "Conditional visibility",
          "Selection limit",
          "Warn about",
          "Linked selection",
        ],
        old?.action,
      ) +
      selectList("target", opts, old?.target) +
      "<p>Scope</p>" +
      selectList(
        "scope",
        ["Entire home", "Same room", ...db.rooms],
        old?.scope,
      ) +
      '<input type=text id=detail placeholder="Warning or selection limit" value="' +
      esc(old?.detail) +
      '"><footer><button onclick="closeModal()">Cancel</button><button id=apply class=primary>Save rule</button></footer>',
  );
  $("apply").onclick = () => {
    const r = Object.fromEntries(
      ["source", "condition", "action", "target", "scope", "detail"].map(
        (k) => [k, $(k).value],
      ),
    );
    if (
      r.action === "Selection limit" &&
      !(Number.isInteger(+r.detail) && +r.detail > 0)
    )
      return alert("Enter a positive whole number");
    const sources = !old && selected.has(r.source) ? [...selected] : [r.source];
    const rules = db.rules.filter((x) => x !== old);
    for (const source of sources) {
      const next = { id: uuid(), ...old, ...r, source };
      if (source === r.target && ["Require", "Exclude"].includes(r.action))
        return alert("Select different options");
      const warning = issue(next, rules);
      if (warning) return alert(warning);
      rules.push(next);
    }
    closeModal();
    change(() => (db.rules = rules));
  };
}
function showRules(c) {
  c.innerHTML =
    "<h2>Dependency rules</h2><p>Saved for future use. Customer selections are unaffected.</p>";
  db.rules.forEach((r, n) => {
    if (r.steps) return;
    let el = document.createElement("div");
    el.className = "rule";
    el.textContent = [
      issue(r, db.rules),
      "IF",
      label(r.source),
      r.condition,
      "THEN",
      r.action,
      label(r.target),
      label(r.scope),
      r.detail,
    ].join(" ");
    for (const [name, fn] of [
      ["Edit", () => ruleDialog(null, r)],
      [
        r.enabled === false ? "Enable" : "Disable",
        () => change(() => (r.enabled = r.enabled === false)),
      ],
      ["Delete", () => change(() => db.rules.splice(n, 1))],
    ]) {
      let b = document.createElement("button");
      b.textContent = name;
      b.onclick = fn;
      el.append(b);
    }
    c.append(el);
  });
}
function createEntity(type) {
  const n = prompt(
    type === "groups" ? "New product group name" : "Room name",
  )?.trim();
  if (n && !db[type].some((k) => label(k) === n))
    change(() => {
      const id = entity(db, type, n);
      if (type === "groups")
        for (const i of db.items) if (selected.has(i.id)) i.group = id;
    });
}
async function versions() {
  try {
    let v = head;
    while (v.parent) {
      v = await api("history/" + v.parent);
      if (
        confirm(
          "Preview version from " +
            new Date(v.time).toLocaleString() +
            "? Cancel for older version.",
        )
      )
        return await restore(await loadVersion(v));
    }
    alert("No earlier versions");
  } catch (e) {
    alert(e.message);
  }
}
