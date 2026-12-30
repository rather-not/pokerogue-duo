/**
 * PokéRogue Duo — Clean-Room Runtime Companion Hook
 *
 * Injected at document-start into https://pokerogue.net/ by MainActivity.
 * - Disables Service Worker registration so the native WebView reliably sees
 *   fresh BattleScene chunks and hooks window.__pkrScene.
 * - Captures allBiomes (Map) and SpeciesDataMap (Object.assign) once at boot.
 * - Synthesizes digital buttons[6]/[7] for Android handheld analog L2/R2 triggers.
 * - Streams live Battle, Catch-Rate, Shop/TM, Biome, and Party snapshots to
 *   Android's window.DuoBridge.updateState(json) every 300ms (deduplicated).
 */
(function () {
  if (window.__duoHookInstalled) {
    return;
  }
  window.__duoHookInstalled = true;

  // ── 1. Service Worker bypass so BattleScene hook always attaches cleanly ──
  try {
    if ("serviceWorker" in navigator && navigator.serviceWorker) {
      navigator.serviceWorker.getRegistrations().then(function (regs) {
        regs.forEach(function (r) { r.unregister(); });
      }).catch(function () {});
      navigator.serviceWorker.register = function () {
        return Promise.resolve({ scope: "/" });
      };
    }
  } catch (_) {}

  // ── 2. Clean-room analog L2/R2 trigger shim for Android handheld gamepads ──
  try {
    var nav = window.navigator;
    var origGetGamepads = nav.getGamepads ? nav.getGamepads.bind(nav) : null;
    if (origGetGamepads) {
      var axisRest = Object.create(null);
      nav.getGamepads = function () {
        var pads = origGetGamepads();
        if (!pads) return pads;
        var out = [];
        for (var i = 0; i < pads.length; i++) {
          var pad = pads[i];
          if (!pad) { out.push(null); continue; }
          var axes = pad.axes || [];
          var key = pad.index + ":" + pad.id;
          var base = axisRest[key] || (axisRest[key] = Object.create(null));
          var cand = [];
          for (var a = 4; a < axes.length; a++) {
            if (typeof base[a] !== "number") base[a] = axes[a];
            cand.push(a);
          }
          var l2 = false, r2 = false;
          if (cand.length >= 2) {
            l2 = Math.abs(axes[cand[0]] - base[cand[0]]) > 0.5;
            r2 = Math.abs(axes[cand[1]] - base[cand[1]]) > 0.5;
          } else if (cand.length === 1) {
            var delta = axes[cand[0]] - base[cand[0]];
            l2 = delta < -0.5;
            r2 = delta > 0.5;
          }
          var nb = pad.buttons || [];
          l2 = l2 || Boolean(nb[6] && (nb[6].pressed || nb[6].value > 0.5));
          r2 = r2 || Boolean(nb[7] && (nb[7].pressed || nb[7].value > 0.5));
          var len = Math.max(nb.length, 8);
          var btns = new Array(len);
          for (var b = 0; b < len; b++) {
            btns[b] = nb[b] ? { pressed: nb[b].pressed, touched: nb[b].touched, value: nb[b].value } : { pressed: false, touched: false, value: 0 };
          }
          btns[6] = { pressed: l2, touched: l2, value: l2 ? 1 : 0 };
          btns[7] = { pressed: r2, touched: r2, value: r2 ? 1 : 0 };
          out.push({
            id: pad.id, index: pad.index, connected: pad.connected, mapping: pad.mapping,
            timestamp: pad.timestamp, axes: axes, buttons: btns, vibrationActuator: pad.vibrationActuator
          });
        }
        return out;
      };
    }
  } catch (_) {}

  // ── 2b. Yield bottom screen to Android IME whenever an HTML text input is focused ──
  var lastTextInputActive = false;
  var blurTimer = null;

  function isTextInputElement(el) {
    if (!el || !document.contains(el)) return false;
    var tag = el.tagName;
    if (tag === "TEXTAREA") return !el.disabled && !el.readOnly;
    if (tag === "INPUT") {
      var t = String(el.type || "text").toLowerCase();
      if (t === "button" || t === "submit" || t === "checkbox" || t === "radio" || t === "file" || t === "hidden" || t === "range") {
        return false;
      }
      return !el.disabled && !el.readOnly;
    }
    return Boolean(el.isContentEditable);
  }

  function pushTextInputState(active) {
    if (active === lastTextInputActive) return;
    lastTextInputActive = active;
    try {
      if (window.DuoBridge && typeof window.DuoBridge.setTextInputActive === "function") {
        window.DuoBridge.setTextInputActive(active);
      }
    } catch (_) {}
  }

  function syncTextInputState() {
    var active = isTextInputElement(document.activeElement);
    if (active) {
      if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
      pushTextInputState(true);
    } else if (lastTextInputActive && !blurTimer) {
      // Short debounce so moving focus between Username -> Password doesn't flicker
      blurTimer = setTimeout(function () {
        blurTimer = null;
        pushTextInputState(isTextInputElement(document.activeElement));
      }, 200);
    }
  }

  document.addEventListener("focusin", syncTextInputState, true);
  document.addEventListener("focusout", syncTextInputState, true);

  // ── 3. Boot-time capture for allBiomes (Map), SpeciesDataMap, and allAbilities ──
  var origMapSet = Map.prototype.set;
  Map.prototype.set = function (k, v) {
    var res = origMapSet.call(this, k, v);
    if (!window.__pkrBiomes && v && typeof v === "object" && typeof v.biomeId === "number" && Array.isArray(v.biomeLinks) && v.pokemonPool) {
      window.__pkrBiomes = this;
      console.log("[DuoHook] Captured allBiomes Map");
    }
    if (window.__pkrBiomes && window.__pkrBiomes.size >= 34) {
      Map.prototype.set = origMapSet;
    }
    return res;
  };

  var origAssign = Object.assign;
  Object.assign = function (target) {
    var res = origAssign.apply(Object, arguments);
    if (!window.__pkrSpecies && arguments.length >= 9 && res && res[1] && res[1].species && res[1].species.speciesId === 1) {
      window.__pkrSpecies = res;
      Object.assign = origAssign;
      console.log("[DuoHook] Captured SpeciesDataMap (" + Object.keys(res).length + " species)");
    }
    return res;
  };

  var origArrayPush = Array.prototype.push;
  Array.prototype.push = function () {
    var res = origArrayPush.apply(this, arguments);
    if (!window.__pkrAbilities && arguments.length > 250 && arguments[0] && arguments[0].id === 0 && arguments[0].i18nKey === "none") {
      window.__pkrAbilities = this;
      Array.prototype.push = origArrayPush;
      console.log("[DuoHook] Captured allAbilities (" + this.length + ")");
    }
    return res;
  };

  // ── 4. Static lookup tables (standard Pokémon / PokéRogue enums) ──
  var TYPES = [
    "NORMAL", "FIGHTING", "FLYING", "POISON", "GROUND", "ROCK", "BUG", "GHOST", "STEEL",
    "FIRE", "WATER", "GRASS", "ELECTRIC", "PSYCHIC", "ICE", "DRAGON", "DARK", "FAIRY", "STELLAR"
  ];
  var NATURES = [
    "Hardy", "Lonely", "Brave", "Adamant", "Naughty", "Bold", "Docile", "Relaxed", "Impish", "Lax",
    "Timid", "Hasty", "Serious", "Jolly", "Naive", "Modest", "Mild", "Quiet", "Bashful", "Rash",
    "Calm", "Gentle", "Sassy", "Careful", "Quirky"
  ];
  var WEATHERS = [
    "", "Sunny", "Rain", "Sandstorm", "Hail", "Snow", "Fog", "Heavy Rain", "Harsh Sun", "Strong Winds"
  ];
  var TERRAINS = ["", "Misty", "Electric", "Grassy", "Psychic"];
  var TIME_NAMES = { "-1": "All", "0": "Dawn", "1": "Day", "2": "Dusk", "3": "Night" };
  var TIER_NAMES = ["COMMON", "GREAT", "ULTRA", "ROGUE", "MASTER", "LUXURY"];
  var BIOME_NAMES = {
    0: "Town", 1: "Plains", 2: "Grassy Field", 3: "Tall Grass", 4: "Metropolis",
    5: "Forest", 6: "Sea", 7: "Swamp", 8: "Beach", 9: "Lake",
    10: "Seabed", 11: "Mountain", 12: "Badlands", 13: "Cave", 14: "Desert",
    15: "Ice Cave", 16: "Meadow", 17: "Power Plant", 18: "Volcano", 19: "Graveyard",
    20: "Dojo", 21: "Factory", 22: "Ancient Ruins", 23: "Wasteland", 24: "Abyss",
    25: "Space", 26: "Construction Site", 27: "Jungle", 28: "Fairy Cave", 29: "Temple",
    30: "Slum", 31: "Snowy Forest", 40: "Island", 41: "Laboratory", 50: "End"
  };

  var BALL_DEFS = [
    { type: 0, shortName: "Poké", mult: 1 },
    { type: 1, shortName: "Great", mult: 1.5 },
    { type: 2, shortName: "Ultra", mult: 2 },
    { type: 3, shortName: "Rogue", mult: 3 },
    { type: 4, shortName: "Master", mult: -1 }
  ];

  var CLASSIC_MILESTONES = [
    { wave: 5, label: "Youngster / Lass" },
    { wave: 8, label: "Rival 1" },
    { wave: 20, label: "Gym Leader (20-cycle)" },
    { wave: 25, label: "Rival 2" },
    { wave: 30, label: "Gym Leader (30-cycle)" },
    { wave: 35, label: "Evil Team Grunt" },
    { wave: 55, label: "Rival 3" },
    { wave: 62, label: "Evil Team Grunts" },
    { wave: 64, label: "Evil Team Grunts" },
    { wave: 66, label: "Evil Team Admin" },
    { wave: 95, label: "Rival 4" },
    { wave: 112, label: "Evil Team Grunts" },
    { wave: 114, label: "Evil Team Admin" },
    { wave: 115, label: "Evil Team Leader" },
    { wave: 145, label: "Rival 5 (Mega Rayquaza)" },
    { wave: 165, label: "Evil Team Boss" },
    { wave: 182, label: "Elite Four #1" },
    { wave: 184, label: "Elite Four #2" },
    { wave: 186, label: "Elite Four #3" },
    { wave: 188, label: "Elite Four #4" },
    { wave: 190, label: "Champion" },
    { wave: 195, label: "Rival Final" },
    { wave: 200, label: "Eternatus" }
  ];

  var ABILITY_IMMUNITIES = {
    "Levitate": { type: "GROUND", note: "Levitate → Ground 0×" },
    "Earth Eater": { type: "GROUND", note: "Earth Eater → Ground 0×" },
    "Flash Fire": { type: "FIRE", note: "Flash Fire → Fire 0×" },
    "Well-Baked Body": { type: "FIRE", note: "Well-Baked Body → Fire 0×" },
    "Water Absorb": { type: "WATER", note: "Water Absorb → Water 0×" },
    "Storm Drain": { type: "WATER", note: "Storm Drain → Water 0×" },
    "Dry Skin": { type: "WATER", note: "Dry Skin → Water 0×, Fire +25%" },
    "Volt Absorb": { type: "ELECTRIC", note: "Volt Absorb → Electric 0×" },
    "Lightning Rod": { type: "ELECTRIC", note: "Lightning Rod → Electric 0×" },
    "Motor Drive": { type: "ELECTRIC", note: "Motor Drive → Electric 0×" },
    "Sap Sipper": { type: "GRASS", note: "Sap Sipper → Grass 0×" },
    "Thick Fat": { type: "", note: "Thick Fat → Fire/Ice ½×" },
    "Heatproof": { type: "", note: "Heatproof → Fire ½×" },
    "Water Bubble": { type: "", note: "Water Bubble → Fire ½×" },
    "Purifying Salt": { type: "", note: "Purifying Salt → Ghost ½×" },
    "Wonder Guard": { type: "", note: "Wonder Guard → Only SE hits" },
    "Tera Shell": { type: "", note: "Tera Shell → Resists at full HP" }
  };

  function typeName(t) {
    return (t >= 0 && t < TYPES.length) ? TYPES[t] : "UNKNOWN";
  }

  function formatLabel(raw) {
    if (!raw || raw === "NONE") return "";
    return String(raw).split("_").map(function (w) {
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(" ");
  }

  function stripMarkup(text) {
    return String(text || "")
      .replace(/\[\/?(?:color|b|i|u|s|shadow|stroke|size)[^\]]*\]/gi, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function statusShort(eff) {
    switch (eff) {
      case 1: return "PSN";
      case 2: return "TOX";
      case 3: return "PAR";
      case 4: return "SLP";
      case 5: return "FRZ";
      case 6: return "BRN";
      case 7: return "FNT";
      default: return "";
    }
  }

  function statusCatchMult(eff) {
    if (eff === 4 || eff === 5) return 2.5;
    if (eff === 1 || eff === 2 || eff === 3 || eff === 6) return 1.5;
    return 1;
  }

  function catShort(cat) {
    if (cat === 0) return "PHY";
    if (cat === 1) return "SPE";
    return "STA";
  }

  function luckTierString(luck) {
    if (luck >= 14) return "SSS";
    if (luck >= 12) return "SS";
    if (luck >= 10) return "S+";
    if (luck >= 9) return "S";
    if (luck >= 8) return "A+";
    if (luck >= 7) return "A";
    if (luck >= 6) return "A-";
    if (luck >= 5) return "B+";
    if (luck >= 4) return "B";
    if (luck >= 3) return "B-";
    if (luck >= 2) return "C+";
    if (luck >= 1) return "C";
    return "D";
  }

  function getPartyLuck(party) {
    var total = 0;
    for (var i = 0; i < party.length; i++) {
      var p = party[i];
      if (!p) continue;
      if (p.isShiny && p.isShiny()) {
        total += (typeof p.variant === "number" ? p.variant : 0) + 1;
      }
      if (p.isFusion && p.isFusion() && p.fusionShiny) {
        total += (typeof p.fusionVariant === "number" ? p.fusionVariant : 0) + 1;
      }
    }
    return Math.min(14, total);
  }

  function getStatStages(p) {
    var out = {};
    var sd = p && p.summonData;
    var stages = sd && sd.statStages;
    var legacy = sd && sd.battleStats;
    var pairs = [["Atk", 1], ["Def", 2], ["SpA", 3], ["SpD", 4], ["Spd", 5], ["Acc", 6], ["Eva", 7]];
    for (var i = 0; i < pairs.length; i++) {
      var stat = pairs[i][1];
      var v = 0;
      if (typeof p.getStatStage === "function") {
        try { v = p.getStatStage(stat) || 0; } catch (_) { v = 0; }
      } else if (stages) {
        v = stages[stat - 1] || 0;
      } else if (legacy) {
        v = legacy[stat] || 0;
      }
      if (v !== 0) out[pairs[i][0]] = v;
    }
    return out;
  }

  function getPossibleAbilityNames(pokemon) {
    var abList = window.__pkrAbilities;
    if (!abList || !pokemon) return [];
    var form = null;
    try {
      if (pokemon.isFusion && pokemon.isFusion() && typeof pokemon.getFusionSpeciesForm === "function") {
        form = pokemon.getFusionSpeciesForm();
      } else if (typeof pokemon.getSpeciesForm === "function") {
        form = pokemon.getSpeciesForm();
      }
    } catch (_) {}
    if (!form) form = pokemon.species;
    if (!form) return [];
    var ids = [form.ability1, form.ability2, form.abilityHidden];
    var seen = Object.create(null);
    var names = [];
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      if (!id || seen[id]) continue;
      seen[id] = true;
      var ab = abList[id];
      if (ab && ab.name) {
        names.push(i === 2 ? (ab.name + " (HA)") : ab.name);
      }
    }
    return names;
  }

  function computeTypeChart(pokemon, includeAbility) {
    var quadWeak = [], weak = [], resist = [], quadResist = [], immune = [], abilityNotes = [];
    var immuneOverrides = Object.create(null);

    if (includeAbility) {
      try {
        var ab = pokemon.getAbility && pokemon.getAbility();
        if (ab && ab.name && ABILITY_IMMUNITIES[ab.name]) {
          var info = ABILITY_IMMUNITIES[ab.name];
          abilityNotes.push(info.note);
          if (info.type) immuneOverrides[info.type] = true;
        }
        if (pokemon.hasPassive && pokemon.hasPassive()) {
          var pas = pokemon.getPassiveAbility && pokemon.getPassiveAbility();
          if (pas && pas.name && ABILITY_IMMUNITIES[pas.name]) {
            var pInfo = ABILITY_IMMUNITIES[pas.name];
            abilityNotes.push("Passive: " + pInfo.note);
            if (pInfo.type) immuneOverrides[pInfo.type] = true;
          }
        }
      } catch (_) {}
    }

    for (var t = 0; t <= 17; t++) {
      var lbl = typeName(t);
      if (immuneOverrides[lbl]) {
        immune.push(lbl);
        continue;
      }
      var mult = 1;
      try {
        mult = pokemon.getAttackTypeEffectiveness(t, { simulated: true });
      } catch (_) { mult = 1; }
      if (mult === 0) immune.push(lbl);
      else if (mult >= 4) quadWeak.push(lbl);
      else if (mult >= 2) weak.push(lbl);
      else if (mult <= 0.25) quadResist.push(lbl);
      else if (mult < 1) resist.push(lbl);
    }
    return { quadWeak: quadWeak, weak: weak, resist: resist, quadResist: quadResist, immune: immune, abilityNotes: abilityNotes };
  }

  var OFF_DROP_MOVES = {
    "Leaf Storm": 2, "Draco Meteor": 2, "Overheat": 2, "Psycho Boost": 2, "Fleur Cannon": 2,
    "Make It Rain": 1, "Superpower": 1, "V-create": 0
  };
  var FAILS_IF_HIT_MOVES = { "Focus Punch": 1 };

  function getMultiHitBounds(attacker, move) {
    try {
      var attrs = (move && move.attrs) || [];
      for (var i = 0; i < attrs.length; i++) {
        var a = attrs[i];
        if (!a) continue;
        var cname = a.constructor && a.constructor.name;
        if (cname === "MultiHitAttr" || typeof a.intrinsicMultiHitType === "number") {
          var t = typeof a.intrinsicMultiHitType === "number" ? a.intrinsicMultiHitType : a.multiHitType;
          if (t === 0) return { min: 2, avg: 2, max: 2 };
          if (t === 2) return { min: 3, avg: 3, max: 3 };
          if (t === 3) return { min: 1, avg: 7, max: 10 };
          if (t === 1) {
            var abName = attacker && attacker.getAbility ? (attacker.getAbility().name || "") : "";
            if (abName === "Skill Link") return { min: 5, avg: 5, max: 5 };
            var items = attacker && attacker.getHeldItems ? serializeHeldItems(attacker) : [];
            if (hasHeldItemNamed(items, "loaded dice")) return { min: 4, avg: 4.5, max: 5 };
            return { min: 2, avg: 3.1, max: 5 };
          }
        }
      }
    } catch (_) {}
    return { min: 1, avg: 1, max: 1 };
  }

  function computeDamagePreview(attacker, defender, move, revealed) {
    try {
      if (!move || move.category === 2) return null;
      var ally = defender.getAlly ? defender.getAlly() : null;
      var res = defender.getAttackDamage({
        source: attacker,
        move: move,
        isCritical: false,
        simulated: true,
        ignoreAbility: !revealed,
        ignoreSourceAbility: false,
        ignoreAllyAbility: !(ally && ally.waveData && ally.waveData.abilityRevealed),
        ignoreSourceAllyAbility: false
      });
      var perHitMax = res && typeof res.damage === "number" ? res.damage : 0;
      if (perHitMax <= 0) return "0%";
      var mh = getMultiHitBounds(attacker, move);
      var minDmg = Math.floor(perHitMax * 0.85) * mh.min;
      var maxDmg = perHitMax * mh.max;
      var hp = Math.max(1, defender.hp);
      var maxHp = Math.max(1, defender.getMaxHp());

      if (defender.isBoss && defender.isBoss() && defender.bossSegments > 1 && defender.bossSegmentIndex > 0) {
        var segSize = maxHp / defender.bossSegments;
        var threshold = defender.bossSegmentIndex * segSize;
        if (hp - minDmg <= threshold) {
          return "Breaks Shield";
        }
      }
      if (minDmg >= hp) return "OHKO";
      if (maxDmg >= hp) return "OHKO?";
      if (minDmg * 2 >= hp) return "2HKO";
      var minPct = Math.round((Math.min(minDmg, hp) / maxHp) * 100);
      var maxPct = Math.round((Math.min(maxDmg, hp) / maxHp) * 100);
      return minPct === maxPct ? (minPct + "%") : (minPct + "%-" + maxPct + "%");
    } catch (_) {
      return null;
    }
  }

  function computeCatchRates(scene, enemy, isTrainer, activeEnemyCount) {
    if (isTrainer) return [];
    var maxHp = Math.max(1, enemy.getMaxHp());
    var hp = Math.max(1, enemy.hp);
    var _3m = 3 * maxHp;
    var _2h = 2 * hp;
    var baseCatchRate = (enemy.species && enemy.species.catchRate) ? enemy.species.catchRate : 45;
    var sMult = enemy.status ? statusCatchMult(enemy.status.effect) : 1;
    var bossLocked = Boolean(enemy.isBoss && enemy.isBoss() && enemy.bossSegmentIndex >= 1);
    var counts = scene.pokeballCounts || {};

    // Count caught dex species for Gen 6 critical capture bonus
    var dexCount = 0;
    try {
      var dd = scene.gameData && scene.gameData.dexData;
      if (dd) {
        for (var k in dd) {
          if (dd[k] && dd[k].caughtAttr) dexCount++;
        }
      }
    } catch (_) {}
    var dexMult = (scene.gameMode && scene.gameMode.isDaily) || dexCount > 800 ? 2.5
      : dexCount > 600 ? 2 : dexCount > 400 ? 1.5 : dexCount > 200 ? 1 : dexCount > 100 ? 0.5 : 0;

    // Catching Charm stack check
    var charmMult = 1;
    try {
      var mods = scene.modifiers || [];
      for (var mi = 0; mi < mods.length; mi++) {
        var mn = mods[mi] && mods[mi].type && mods[mi].type.name;
        if (mn && mn.toLowerCase().indexOf("catching charm") >= 0) {
          charmMult = Math.pow(2, mods[mi].stackCount || 1);
        }
      }
    } catch (_) {}

    return BALL_DEFS.map(function (b) {
      var count = Number(counts[b.type] || 0);
      var blocked = null;
      if (activeEnemyCount > 1) blocked = "KO 1 foe";
      else if (bossLocked && b.type !== 4) blocked = "Shields";

      if (b.mult === -1) {
        return { type: b.type, shortName: b.shortName, count: count, chancePct: 100, critPct: 0, blocked: blocked };
      }
      var modRate = Math.round((((_3m - _2h) * baseCatchRate * b.mult) / _3m) * sMult);
      if (modRate >= 255) {
        return { type: b.type, shortName: b.shortName, count: count, chancePct: 100, critPct: 0, blocked: blocked };
      }
      if (modRate <= 0) {
        return { type: b.type, shortName: b.shortName, count: count, chancePct: 0, critPct: 0, blocked: blocked };
      }
      var shakeProb = Math.round(65536 / Math.pow(255 / modRate, 0.1875));
      var pShake = Math.min(1, Math.max(0, shakeProb / 65536));
      var critRaw = Math.floor((charmMult * dexMult * Math.min(255, modRate)) / 6);
      var pCrit = Math.min(1, Math.max(0, critRaw / 256));
      var pTotal = pCrit * pShake + (1 - pCrit) * Math.pow(pShake, 3);
      var rawPct = pTotal * 100;
      var chancePct = rawPct < 10 ? Math.round(rawPct * 10) / 10 : Math.round(rawPct);
      return {
        type: b.type, shortName: b.shortName, count: count,
        chancePct: Math.min(100, Math.max(0, chancePct)),
        critPct: Math.round(pCrit * 100),
        blocked: blocked
      };
    });
  }

  function serializeMoves(pokemon) {
    try {
      return pokemon.getMoveset().map(function (pm) {
        var m = pm.getMove();
        var maxPp = pm.getMovePp();
        var effType = m.type;
        try { effType = pokemon.getMoveType(m); } catch (_) {}
        return {
          name: pm.getName(),
          type: typeName(effType),
          category: catShort(m.category),
          power: m.power > 0 ? m.power : 0,
          accuracy: m.accuracy > 0 ? m.accuracy : 0,
          pp: Math.max(0, maxPp - pm.ppUsed),
          maxPp: maxPp
        };
      });
    } catch (_) { return []; }
  }

  function serializeHeldItems(pokemon) {
    try {
      return pokemon.getHeldItems().map(function (it) {
        return {
          name: (it.type && it.type.name) ? it.type.name : "Item",
          count: it.getStackCount ? it.getStackCount() : (it.stackCount || 1)
        };
      });
    } catch (_) { return []; }
  }

  function serializeShopOption(opt, party, money) {
    try {
      var mto = opt && opt.modifierTypeOption;
      var modType = mto && mto.type;
      if (!modType) return null;
      var cost = Number(mto.cost || 0);
      var tier = TIER_NAMES[modType.tier || 0] || "COMMON";
      var desc = "";
      try { desc = stripMarkup(modType.getDescription ? modType.getDescription() : ""); } catch (_) {}

      var tm = null;
      var usableBy = [];

      if (typeof modType.moveId === "number") {
        var canLearn = [], alreadyKnows = [];
        for (var i = 0; i < party.length; i++) {
          var p = party[i];
          try {
            if (p.isTmCompatible(modType.moveId, true)) canLearn.push(p.getNameToRender());
            else if (p.isTmCompatible(modType.moveId, false)) alreadyKnows.push(p.getNameToRender());
          } catch (_) {}
        }
        var tmType = "UNKNOWN";
        if (typeof modType.iconImage === "string" && modType.iconImage.indexOf("tm_") === 0) {
          tmType = modType.iconImage.slice(3).toUpperCase();
        }
        tm = {
          moveName: modType.name || "TM",
          type: tmType,
          category: "TM",
          power: 0,
          accuracy: 0,
          pp: 0,
          canLearn: canLearn,
          alreadyKnows: alreadyKnows
        };
      } else if (typeof modType.selectFilter === "function") {
        for (var j = 0; j < party.length; j++) {
          try {
            var msg = modType.selectFilter(party[j]);
            if (msg === null || msg === undefined) {
              usableBy.push(party[j].getNameToRender());
            }
          } catch (_) {}
        }
      }

      return {
        name: modType.name || "Item",
        tier: tier,
        cost: cost,
        affordable: cost <= money,
        description: desc,
        tm: tm,
        usableBy: usableBy
      };
    } catch (_) { return null; }
  }

  function serializeShopState(scene, party) {
    try {
      var handler = scene.ui && scene.ui.getHandler ? scene.ui.getHandler() : null;
      if (!handler || !handler.active || !Array.isArray(handler.options) || !Array.isArray(handler.shopOptionsRows)) {
        return { active: false, rerollCost: -1, rewards: [], shopItems: [] };
      }
      var money = scene.money || 0;
      var rewards = [];
      for (var i = 0; i < handler.options.length; i++) {
        var r = serializeShopOption(handler.options[i], party, money);
        if (r) rewards.push(r);
      }
      var shopItems = [];
      for (var rIdx = 0; rIdx < handler.shopOptionsRows.length; rIdx++) {
        var row = handler.shopOptionsRows[rIdx];
        if (!Array.isArray(row)) continue;
        for (var cIdx = 0; cIdx < row.length; cIdx++) {
          var s = serializeShopOption(row[cIdx], party, money);
          if (s) shopItems.push(s);
        }
      }
      var rerollCost = typeof handler.rerollCost === "number" ? handler.rerollCost : -1;
      return { active: rewards.length > 0 || shopItems.length > 0, rerollCost: rerollCost, rewards: rewards, shopItems: shopItems };
    } catch (_) {
      return { active: false, rerollCost: -1, rewards: [], shopItems: [] };
    }
  }

  function getSpeciesInfo(speciesId) {
    var sm = window.__pkrSpecies;
    var entry = sm && sm[speciesId];
    var sp = entry && entry.species;
    var name = (sp && sp.name) ? sp.name : ("#" + speciesId);
    var rootId = speciesId;
    try {
      if (sp && typeof sp.getRootSpeciesId === "function") {
        rootId = sp.getRootSpeciesId();
      } else if (entry && entry.prevolution) {
        var cur = speciesId;
        var guard = 0;
        while (sm[cur] && sm[cur].prevolution && guard++ < 5) {
          cur = sm[cur].prevolution;
        }
        rootId = cur;
      }
    } catch (_) {}
    return { name: name, rootId: rootId };
  }

  function countDexCaught(scene) {
    var count = 0;
    try {
      var dd = scene && scene.gameData && scene.gameData.dexData;
      if (!dd) return -1;
      for (var k in dd) {
        if (dd[k] && dd[k].caughtAttr) count++;
      }
    } catch (_) { return -1; }
    return count;
  }

  function buildBiomeGraph(scene, timeOfDay) {
    var bm = window.__pkrBiomes;
    if (!bm || !bm.size) return [];

    var dd = (scene && scene.gameData && scene.gameData.dexData) || null;
    var hasDex = Boolean(dd && Object.keys(dd).length > 0);

    function dexStatusFor(speciesId, rootId) {
      if (!hasDex) return "u"; // unknown (not logged in / dex not loaded)
      var rootCaught = Boolean(dd[rootId] && dd[rootId].caughtAttr);
      if (!rootCaught) return "s"; // missing starter line!
      var spCaught = Boolean(dd[speciesId] && dd[speciesId].caughtAttr);
      if (!spCaught) return "d"; // starter unlocked, evolution missing from Dex
      return "c"; // caught
    }

    var nodes = [];
    bm.forEach(function (biome, biomeId) {
      var missingRootSet = Object.create(null);
      var missingDexSet = Object.create(null);
      var allSpeciesSet = Object.create(null);

      function collectPool(poolByTime) {
        if (!poolByTime) return [];
        var seen = Object.create(null);
        var out = [];
        function addList(arr) {
          if (!Array.isArray(arr)) return;
          for (var i = 0; i < arr.length; i++) {
            var sid = arr[i];
            if (seen[sid]) continue;
            seen[sid] = true;
            var info = getSpeciesInfo(sid);
            var st = dexStatusFor(sid, info.rootId);
            allSpeciesSet[sid] = true;
            if (st === "s") missingRootSet[info.rootId] = true;
            else if (st === "d") missingDexSet[sid] = true;
            out.push({ id: sid, name: info.name, st: st });
          }
        }
        addList(poolByTime[-1]);
        if (timeOfDay !== -1) addList(poolByTime[timeOfDay]);
        else { addList(poolByTime[0]); addList(poolByTime[1]); addList(poolByTime[2]); addList(poolByTime[3]); }
        return out;
      }

      var links = (biome.biomeLinks || []).map(function (lk) {
        if (Array.isArray(lk)) {
          var w = Math.max(1, Number(lk[1]) || 1);
          return { toId: lk[0], weight: w, chancePct: Math.round(100 / w) };
        }
        return { toId: lk, weight: 1, chancePct: 100 };
      });
      var p = biome.pokemonPool || {};
      var pools = {
        common: collectPool(p[0]),
        uncommon: collectPool(p[1]),
        rare: collectPool(p[2]),
        superRare: collectPool(p[3]),
        ultraRare: collectPool(p[4]),
        boss: collectPool(p[5]),
        bossRare: collectPool(p[6]),
        bossSuperRare: collectPool(p[7]),
        bossUltraRare: collectPool(p[8])
      };
      nodes.push({
        id: biomeId,
        name: BIOME_NAMES[biomeId] || ("Biome #" + biomeId),
        links: links,
        hasDex: hasDex,
        missingStarters: Object.keys(missingRootSet).length,
        missingDex: Object.keys(missingDexSet).length,
        totalSpecies: Object.keys(allSpeciesSet).length,
        pools: pools
      });
    });
    nodes.sort(function (a, b) { return a.id - b.id; });
    return nodes;
  }

  function getNextMilestone(wave, isClassic) {
    if (!isClassic || wave <= 0) return null;
    for (var i = 0; i < CLASSIC_MILESTONES.length; i++) {
      if (CLASSIC_MILESTONES[i].wave >= wave) {
        return { wave: CLASSIC_MILESTONES[i].wave, label: CLASSIC_MILESTONES[i].label, inWaves: CLASSIC_MILESTONES[i].wave - wave };
      }
    }
    return null;
  }

  var STAT_LABELS = ["HP", "Atk", "Def", "SpA", "SpD", "Spd"];
  var HEAL_MOVE_NAMES = {
    "Recover": 1, "Roost": 1, "Soft-Boiled": 1, "Slack Off": 1, "Milk Drink": 1,
    "Moonlight": 1, "Morning Sun": 1, "Synthesis": 1, "Shore Up": 1, "Synthesis": 1,
    "Wish": 1, "Rest": 1, "Heal Order": 1, "Strength Sap": 1, "Jungle Healing": 1, "Life Dew": 1
  };
  var SETUP_MOVE_NAMES = {
    "Swords Dance": 1, "Nasty Plot": 1, "Dragon Dance": 1, "Quiver Dance": 1, "Shell Smash": 1,
    "Calm Mind": 1, "Bulk Up": 1, "Coil": 1, "Shift Gear": 1, "Victory Dance": 1,
    "Tail Glow": 1, "Agility": 1, "Rock Polish": 1, "Iron Defense": 1, "Cosmic Power": 1,
    "Belly Drum": 1, "Geomancy": 1, "Work Up": 1, "Growth": 1, "Hone Claws": 1, "Fillet Away": 1
  };
  var DOT_MOVE_NAMES = {
    "Leech Seed": 1, "Salt Cure": 1, "Curse": 1, "Soak": 1, "Will-O-Wisp": 1,
    "Whirlpool": 1, "Fire Spin": 1, "Infestation": 1, "Sand Tomb": 1, "Snap Trap": 1, "Magma Storm": 1
  };
  var DEBUFF_MOVE_NAMES = {
    "Snarl": 1, "Eerie Impulse": 1, "Confide": 1, "Struggle Bug": 1, "Mystical Fire": 1,
    "Skitter Smack": 1, "Spirit Break": 1, "Light Screen": 1, "Haze": 1, "Clear Smog": 1,
    "Topsy-Turvy": 1, "Mud-Slap": 1, "Sand Attack": 1, "Flash": 1, "Captivate": 1, "Lunge": 1
  };

  function safeBigInt(v) {
    try {
      if (typeof v === "bigint") return v;
      if (typeof v === "number") return BigInt(Math.trunc(v));
      if (typeof v === "string" && v) return BigInt(v);
    } catch (_) {}
    return 0n;
  }

  function itemCountNamed(items, substr) {
    var needle = substr.toLowerCase();
    var total = 0;
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].name && items[i].name.toLowerCase().indexOf(needle) >= 0) {
        total += Number(items[i].count || 1);
      }
    }
    return total;
  }

  function hasHeldItemNamed(items, substr) {
    return itemCountNamed(items, substr) > 0;
  }

  function buildSimBag(items) {
    return {
      berries: {
        sitrus: itemCountNamed(items, "sitrus berry"),
        oran: itemCountNamed(items, "oran berry"),
        enigma: itemCountNamed(items, "enigma berry"),
        liechi: itemCountNamed(items, "liechi berry"),
        ganlon: itemCountNamed(items, "ganlon berry"),
        petaya: itemCountNamed(items, "petaya berry"),
        apicot: itemCountNamed(items, "apicot berry"),
        salac: itemCountNamed(items, "salac berry"),
        starf: itemCountNamed(items, "starf berry"),
        lansat: itemCountNamed(items, "lansat berry"),
        lum: itemCountNamed(items, "lum berry")
      },
      items: {
        reviver: itemCountNamed(items, "reviver seed"),
        leftovers: itemCountNamed(items, "leftovers"),
        shellBell: itemCountNamed(items, "shell bell"),
        focusBand: itemCountNamed(items, "focus band"),
        focusSash: itemCountNamed(items, "focus sash"),
        quickClaw: itemCountNamed(items, "quick claw"),
        kingsRock: itemCountNamed(items, "king's rock") + itemCountNamed(items, "kings rock"),
        scopeLens: itemCountNamed(items, "scope lens") + itemCountNamed(items, "razor claw"),
        wideLens: itemCountNamed(items, "wide lens"),
        lifeOrb: itemCountNamed(items, "life orb")
      }
    };
  }

  function extractMoveEffects(move) {
    var statEffects = [];
    var recoil = null;
    var drain = 0;
    try {
      var attrs = (move && move.attrs) || [];
      var baseChance = (move && typeof move.chance === "number" && move.chance > 0) ? move.chance : 100;
      for (var i = 0; i < attrs.length; i++) {
        var a = attrs[i];
        if (!a) continue;
        var cname = a.constructor && a.constructor.name;
        if (cname === "StatStageChangeAttr" || (Array.isArray(a.stats) && typeof a.stages === "number")) {
          var filtered = [];
          for (var si = 0; si < a.stats.length; si++) {
            if (a.stats[si] >= 1 && a.stats[si] <= 5) filtered.push(a.stats[si]);
          }
          if (filtered.length > 0 && a.stages !== 0) {
            statEffects.push({
              stats: filtered,
              stages: a.stages,
              self: Boolean(a.selfTarget),
              chance: a.selfTarget ? 100 : baseChance
            });
          }
        } else if (cname === "RecoilAttr" || typeof a.damageRatio === "number") {
          recoil = { ratio: a.damageRatio || 0.25, useHp: Boolean(a.useHp) };
        } else if (cname === "HitHealAttr" || (typeof a.healRatio === "number" && a.healStat !== undefined)) {
          drain = a.healRatio || 0.5;
        }
      }
    } catch (_) {}
    return { statEffects: statEffects, recoil: recoil, drain: drain };
  }

  function heldItemsSig(mon) {
    try {
      var list = serializeHeldItems(mon);
      return list.map(function (it) { return it.name + ":" + it.count; }).join(",");
    } catch (_) { return ""; }
  }

  function computeCatchValue(scene, enemy, hasIvScanner) {
    try {
      var sp = enemy.species;
      if (!sp) return null;
      var rootId = sp.getRootSpeciesId ? sp.getRootSpeciesId() : sp.speciesId;
      var dd = scene.gameData && scene.gameData.dexData;
      var sd = scene.gameData && scene.gameData.starterData;
      var rootEntry = dd && dd[rootId];
      var spEntry = dd && dd[sp.speciesId];
      var starterEntry = sd && sd[rootId];

      var rootCaught = safeBigInt(rootEntry && rootEntry.caughtAttr);
      var spCaught = safeBigInt(spEntry && spEntry.caughtAttr);
      var isNewStarter = rootCaught === 0n;
      var isNewDex = spCaught === 0n;

      var isShiny = Boolean(enemy.isShiny && enemy.isShiny());
      var variant = typeof enemy.variant === "number" ? enemy.variant : 0;
      var shinyTier = isShiny ? (variant + 1) : 0;
      var variantBit = variant === 1 ? 32n : variant === 2 ? 64n : 16n;
      var isNewShiny = isShiny && ((rootCaught & 2n) === 0n || (rootCaught & variantBit) === 0n);

      var formIndex = typeof enemy.formIndex === "number" ? enemy.formIndex : 0;
      var formBit = 128n << BigInt(Math.max(0, Math.min(30, formIndex)));
      var isNewForm = !isNewStarter && formIndex > 0 && ((rootCaught & formBit) === 0n);

      var nature = enemy.getNature ? enemy.getNature() : 0;
      var natureAttr = Number((rootEntry && rootEntry.natureAttr) || 0);
      var isNewNature = !isNewStarter && ((natureAttr & (1 << (nature + 1))) === 0);

      var form = enemy.getSpeciesForm ? enemy.getSpeciesForm() : sp;
      var abAttr = Number((starterEntry && starterEntry.abilityAttr) || 0);
      var isNewHA = Boolean(
        enemy.abilityIndex === 2
        && form && form.abilityHidden > 0
        && ((abAttr & 4) === 0)
      );

      var savedIvs = (rootEntry && Array.isArray(rootEntry.ivs)) ? rootEntry.ivs : [0, 0, 0, 0, 0, 0];
      var wildIvs = Array.isArray(enemy.ivs) ? enemy.ivs.slice(0, 6) : [];
      var ivUpgrades = [];
      var totalDelta = 0;
      var perfectCount = 0;
      if (wildIvs.length === 6) {
        for (var i = 0; i < 6; i++) {
          var wv = Number(wildIvs[i] || 0);
          var sv = Number(savedIvs[i] || 0);
          if (wv >= 31) perfectCount++;
          if (wv > sv) {
            ivUpgrades.push({ stat: STAT_LABELS[i], cur: sv, wild: wv, delta: wv - sv });
            totalDelta += (wv - sv);
          }
        }
      }

      return {
        hasIvScanner: hasIvScanner,
        isNewStarter: isNewStarter,
        isNewDex: isNewDex,
        isNewShiny: isNewShiny,
        shinyTier: shinyTier,
        isNewForm: isNewForm,
        isNewNature: isNewNature,
        isNewHA: isNewHA,
        candyCount: starterEntry ? Number(starterEntry.candyCount || 0) : 0,
        ivUpgrades: ivUpgrades,
        totalDelta: totalDelta,
        perfectCount: perfectCount,
        wildIvs: wildIvs
      };
    } catch (_) {
      return null;
    }
  }

  function safeSimulateMoveDamage(attacker, defender, move, ignoreDefAb, ignoreSrcAb) {
    if (!move || move.category === 2) return null;
    var effType = move.type;
    try { effType = attacker.getMoveType(move); } catch (_) {}

    var eff = 1;
    try {
      eff = defender.getMoveEffectiveness(attacker, move, ignoreDefAb, true);
    } catch (_) {
      try { eff = defender.getAttackTypeEffectiveness(effType, { source: attacker, simulated: true, move: move }); } catch (_) { eff = 1; }
    }
    if (eff === 0) {
      return { eff: 0, minDmg: 0, maxDmg: 0, maxPct: 0, koText: "0×", breaksShield: false };
    }

    var maxDmg = -1;
    try {
      var res = defender.getAttackDamage({
        source: attacker,
        move: move,
        isCritical: false,
        simulated: true,
        ignoreAbility: ignoreDefAb,
        ignoreSourceAbility: ignoreSrcAb,
        ignoreAllyAbility: true,
        ignoreSourceAllyAbility: true
      });
      if (res && typeof res.damage === "number") {
        maxDmg = res.damage;
      }
    } catch (_) {}

    // Fallback Gen 6+ damage estimate if unsummoned bench mon lacks summonData
    if (maxDmg < 0) {
      try {
        var lv = attacker.level || 50;
        var pwr = move.power > 0 ? move.power : 60;
        var isSpec = move.category === 1;
        var atk = attacker.getStat ? attacker.getStat(isSpec ? 3 : 1) : 100;
        var def = defender.getStat ? defender.getStat(isSpec ? 4 : 2) : 100;
        var stab = (attacker.getTypes && attacker.getTypes({ returnOriginalTypesIfStellar: true }).indexOf(effType) >= 0) ? 1.5 : 1;
        maxDmg = Math.max(1, Math.floor(((((2 * lv) / 5 + 2) * pwr * (atk / Math.max(1, def))) / 50 + 2) * stab * eff));
      } catch (_) {
        maxDmg = 0;
      }
    }

    var mh = getMultiHitBounds(attacker, move);
    var perHitMax = maxDmg;
    var minDmg = Math.floor(perHitMax * 0.85) * mh.min;
    maxDmg = perHitMax * mh.max;
    var avgDmg = Math.round(perHitMax * 0.925 * mh.avg);
    var hp = Math.max(1, defender.hp || defender.getMaxHp());
    var maxHp = Math.max(1, defender.getMaxHp());
    var breaksShield = false;
    if (defender.isBoss && defender.isBoss() && defender.bossSegments > 1 && defender.bossSegmentIndex > 0) {
      var segSize = maxHp / defender.bossSegments;
      var threshold = defender.bossSegmentIndex * segSize;
      if (hp - minDmg <= threshold) breaksShield = true;
    }
    var koText = breaksShield ? "Shield" : (minDmg >= hp ? "OHKO" : (maxDmg >= hp ? "OHKO?" : (minDmg * 2 >= hp ? "2HKO" : (Math.round((Math.min(maxDmg, hp) / maxHp) * 100) + "%"))));
    return {
      eff: eff,
      minDmg: minDmg,
      avgDmg: avgDmg,
      maxDmg: maxDmg,
      maxPct: Math.round((maxDmg / maxHp) * 100),
      curPct: Math.round((maxDmg / hp) * 100),
      koText: koText,
      breaksShield: breaksShield,
      hits: mh.max > 1 ? mh.avg : 1
    };
  }

  function estimateFairStabThreats(enemy, player) {
    var list = [];
    try {
      var eTypes = enemy.getTypes ? enemy.getTypes({ returnOriginalTypesIfStellar: true }) : [];
      var lv = enemy.level || 50;
      var eAtk = enemy.getStat ? enemy.getStat(1) : 100;
      var eSpA = enemy.getStat ? enemy.getStat(3) : 100;
      var pDef = player.getStat ? player.getStat(2) : 100;
      var pSpD = player.getStat ? player.getStat(4) : 100;
      var pHp = Math.max(1, player.hp || player.getMaxHp());
      var pMaxHp = Math.max(1, player.getMaxHp());
      var bestRatio = Math.max(eAtk / Math.max(1, pDef), eSpA / Math.max(1, pSpD));
      for (var i = 0; i < eTypes.length; i++) {
        var t = eTypes[i];
        var eff = 1;
        try { eff = player.getAttackTypeEffectiveness(t, { source: enemy, simulated: true }); } catch (_) {}
        var dmg = eff === 0 ? 0 : Math.max(1, Math.floor(((((2 * lv) / 5 + 2) * 80 * bestRatio) / 50 + 2) * 1.5 * eff));
        list.push({
          name: "Est. " + formatLabel(typeName(t)) + " STAB",
          type: typeName(t),
          power: 80,
          accuracy: 100,
          priority: 0,
          eff: eff,
          minDmg: Math.floor(dmg * 0.85),
          avgDmg: Math.round(dmg * 0.925),
          maxDmg: dmg,
          maxPct: Math.round((dmg / pMaxHp) * 100),
          curPct: Math.round((dmg / pHp) * 100),
          seen: false,
          estimated: true,
          offDrop: 0,
          failsIfHit: false
        });
      }
    } catch (_) {}
    return list;
  }

  function computePureMatchupScore(mon, opp) {
    try {
      var oppTypes = opp.getTypes ? opp.getTypes({ returnOriginalTypesIfStellar: true }) : [];
      var monSpd = (mon.isOnField && mon.isOnField() && mon.getEffectiveStat) ? mon.getEffectiveStat(5) : (mon.getStat ? mon.getStat(5) : 50);
      var oppSpd = (opp.isOnField && opp.isOnField() && opp.getEffectiveStat) ? opp.getEffectiveStat(5) : (opp.getStat ? opp.getStat(5) : 50);
      var faster = monSpd >= oppSpd;
      var defScore = 1;
      for (var ti = 0; ti < oppTypes.length; ti++) {
        var te = 1;
        try { te = mon.getAttackTypeEffectiveness(oppTypes[ti], { source: opp, simulated: true }); } catch (_) {}
        defScore /= Math.max(te, 0.25);
      }
      var moves = mon.getMoveset ? mon.getMoveset() : [];
      var offSum = 0, offCount = 0;
      for (var mi = 0; mi < moves.length; mi++) {
        var pm = moves[mi];
        var m = pm && pm.getMove ? pm.getMove() : null;
        if (!m || m.category === 2) continue;
        var maxPp = pm.getMovePp ? pm.getMovePp() : 10;
        if (maxPp - (pm.ppUsed || 0) <= 0) continue;
        var mEff = 1;
        try { mEff = opp.getAttackTypeEffectiveness(m.type, { source: mon, simulated: true }); } catch (_) {}
        var monTypes = mon.getTypes ? mon.getTypes({ returnOriginalTypesIfStellar: true }) : [];
        if (monTypes.indexOf(m.type) >= 0) mEff *= 1.5;
        offSum += mEff;
        offCount++;
      }
      var offAvg = offSum / (offCount || 1);
      var hpR = mon.getHpRatio ? mon.getHpRatio(true) : (mon.hp / Math.max(1, mon.getMaxHp()));
      var oppHpR = opp.getHpRatio ? opp.getHpRatio(true) : (opp.hp / Math.max(1, opp.getMaxHp()));
      var u = hpR + (1 - oppHpR);
      if (hpR <= 0.2 && mon.isOnField && mon.isOnField()) {
        if (!faster && offAvg < 1.5 && defScore < 1.5) u *= 0.85;
        else u = 1 - hpR + (faster ? 0.2 : 0.1);
      } else if (faster) {
        u *= 1.25;
      } else if (hpR > 0.2 && hpR <= 0.4) {
        u *= 0.5;
      }
      return Math.round((offAvg + defScore) * Math.min(u, 1) * 100) / 100;
    } catch (_) {
      return 1;
    }
  }

  var seenMovesWave = -1;
  var seenMovesByEnemy = Object.create(null);

  function getEnemySeenMoveIds(enemy, wave) {
    if (wave !== seenMovesWave) {
      seenMovesWave = wave;
      seenMovesByEnemy = Object.create(null);
    }
    var eid = enemy && enemy.id;
    var set = (eid != null && seenMovesByEnemy[eid]) ? seenMovesByEnemy[eid] : Object.create(null);
    if (eid != null) seenMovesByEnemy[eid] = set;
    // 1. Check summonData.moveHistory (current switch-in)
    try {
      var hist = (enemy.summonData && enemy.summonData.moveHistory) || [];
      for (var i = 0; i < hist.length; i++) {
        if (hist[i] && typeof hist[i].move === "number" && hist[i].move > 0) {
          set[hist[i].move] = true;
        }
      }
    } catch (_) {}
    // 2. Check ppUsed > 0 (persists across switches for the entire battle!)
    try {
      var ms = enemy.getMoveset ? enemy.getMoveset() : [];
      for (var j = 0; j < ms.length; j++) {
        var pm = ms[j];
        if (pm && pm.ppUsed > 0 && typeof pm.moveId === "number") {
          set[pm.moveId] = true;
        }
      }
    } catch (_) {}
    return set;
  }

  var cachedPlanKey = "";
  var cachedPlan = null;

  function buildBattlePlan(scene, currentBattle, party, activeIds, enemyParty, activeEnemyIds, isTrainer, trickRoom, wType, tType, arenaTags) {
    var alivePlayers = [];
    for (var pi = 0; pi < party.length; pi++) {
      if (party[pi] && !(party[pi].isFainted && party[pi].isFainted()) && party[pi].hp > 0) {
        alivePlayers.push(party[pi]);
      }
    }
    var aliveEnemies = [];
    for (var ei = 0; ei < enemyParty.length; ei++) {
      if (enemyParty[ei] && !(enemyParty[ei].isFainted && enemyParty[ei].isFainted()) && enemyParty[ei].hp > 0) {
        aliveEnemies.push(enemyParty[ei]);
      }
    }
    if (alivePlayers.length === 0 || aliveEnemies.length === 0) return null;

    var playerStealthRock = false;
    var playerSpikes = 0;
    for (var hi = 0; hi < (arenaTags || []).length; hi++) {
      var ht = arenaTags[hi];
      if (ht.side === "YOU") {
        var hn = ht.name.toLowerCase();
        if (hn.indexOf("stealth rock") >= 0) playerStealthRock = true;
        else if (hn.indexOf("spikes") >= 0 && hn.indexOf("toxic") < 0) playerSpikes++;
      }
    }

    var berryPouchStacks = 0;
    try {
      var modsBp = scene.modifiers || [];
      for (var bpi = 0; bpi < modsBp.length; bpi++) {
        var bpm = modsBp[bpi];
        if (bpm && typeof bpm.pokemonId !== "number" && bpm.type && bpm.type.name === "Berry Pouch") {
          berryPouchStacks += (bpm.getStackCount ? bpm.getStackCount() : (bpm.stackCount || 1));
        }
      }
    } catch (_) {}
    var berryPouchPct = Math.min(90, berryPouchStacks * 30);

    var seenSet = currentBattle.seenEnemyPartyMemberIds;
    var keyParts = [
      currentBattle.waveIndex || 0,
      currentBattle.turn || 0,
      trickRoom ? 1 : 0,
      wType || 0,
      tType || 0,
      playerStealthRock ? 1 : 0,
      playerSpikes,
      berryPouchPct,
      currentBattle.enemySwitchCounter || 0
    ];
    for (var kp = 0; kp < alivePlayers.length; kp++) {
      var pl = alivePlayers[kp];
      var plSpd = (activeIds[pl.id] && pl.getEffectiveStat) ? pl.getEffectiveStat(5) : (pl.getStat ? pl.getStat(5) : 0);
      keyParts.push(pl.id + ":" + pl.hp + ":" + (activeIds[pl.id] ? 1 : 0) + ":" + plSpd + ":" + heldItemsSig(pl) + ":" + (pl.status ? pl.status.effect : 0) + ":" + JSON.stringify(getStatStages(pl)));
    }
    for (var ke = 0; ke < aliveEnemies.length; ke++) {
      var en = aliveEnemies[ke];
      var enSeen = Boolean(activeEnemyIds[en.id] || (seenSet && seenSet.has && seenSet.has(en.id)));
      var seenMoveCount = Object.keys(getEnemySeenMoveIds(en, currentBattle.waveIndex || 0)).length;
      var enSpd = (activeEnemyIds[en.id] && en.getEffectiveStat) ? en.getEffectiveStat(5) : (en.getStat ? en.getStat(5) : 0);
      var enTrapped = Boolean(en.isTrapped && en.isTrapped());
      keyParts.push(en.id + ":" + en.hp + ":" + (activeEnemyIds[en.id] ? 1 : 0) + ":" + (enSeen ? 1 : 0) + ":" + (en.waveData && en.waveData.abilityRevealed ? 1 : 0) + ":" + seenMoveCount + ":" + enSpd + ":" + heldItemsSig(en) + ":" + (enTrapped ? 1 : 0) + ":" + (en.bossSegmentIndex || 0) + ":" + (en.status ? en.status.effect : 0) + ":" + JSON.stringify(getStatStages(en)));
    }
    var planKey = keyParts.join("|");
    if (planKey === cachedPlanKey && cachedPlan) {
      return cachedPlan;
    }

    var pNodes = alivePlayers.map(function (p, idx) {
      var items = serializeHeldItems(p);
      var moves = [];
      try {
        moves = p.getMoveset().map(function (pm) {
          var m = pm.getMove();
          var maxPp = pm.getMovePp();
          var effType = m.type;
          try { effType = p.getMoveType(m); } catch (_) {}
          var mName = pm.getName();
          return {
            id: m.id,
            name: mName,
            type: typeName(effType),
            category: catShort(m.category),
            power: m.power > 0 ? m.power : 0,
            accuracy: m.accuracy > 0 ? m.accuracy : 100,
            priority: typeof m.priority === "number" ? m.priority : 0,
            pp: Math.max(0, maxPp - pm.ppUsed),
            isHeal: Boolean(HEAL_MOVE_NAMES[mName]),
            isSetup: Boolean(SETUP_MOVE_NAMES[mName])
          };
        });
      } catch (_) {}
      var spd = (activeIds[p.id] && p.getEffectiveStat) ? p.getEffectiveStat(5) : (p.getStat ? p.getStat(5) : 50);
      var rockEff = 1;
      try { rockEff = p.getAttackTypeEffectiveness(5, { simulated: true }); } catch (_) {}
      var pTypes = p.getTypes({ returnOriginalTypesIfStellar: true }).map(typeName);
      var pAbName = p.getAbility ? (p.getAbility().name || "") : "";
      var isGrounded = pTypes.indexOf("FLYING") < 0 && pAbName !== "Levitate";
      var pBag = buildSimBag(items);
      return {
        idx: idx,
        id: p.id,
        name: p.getNameToRender(),
        level: p.level,
        hp: p.hp,
        maxHp: p.getMaxHp(),
        hpPct: Math.round(p.getHpRatio(true) * 100),
        isActive: Boolean(activeIds[p.id]),
        types: pTypes,
        spd: spd,
        rockEff: rockEff,
        isGrounded: isGrounded,
        status: statusShort(p.status && p.status.effect),
        hasSitrus: pBag.berries.sitrus > 0,
        hasReviver: pBag.items.reviver > 0,
        berries: pBag.berries,
        simItems: pBag.items,
        pinchThresh: pAbName === "Gluttony" ? 0.5 : 0.25,
        cheekPouch: pAbName === "Cheek Pouch",
        unaware: pAbName === "Unaware",
        contrary: pAbName === "Contrary",
        magicGuard: pAbName === "Magic Guard",
        rockHead: pAbName === "Rock Head",
        moves: moves
      };
    });

    var eNodes = aliveEnemies.map(function (e, idx) {
      var items = serializeHeldItems(e);
      var revealed = Boolean(e.waveData && e.waveData.abilityRevealed);
      var isAct = Boolean(activeEnemyIds[e.id]);
      var seen = Boolean(isAct || (seenSet && seenSet.has && seenSet.has(e.id)));
      var seenMoveIds = getEnemySeenMoveIds(e, currentBattle.waveIndex || 0);
      var moves = [];
      try {
        moves = e.getMoveset().map(function (pm) {
          var m = pm.getMove();
          var maxPp = pm.getMovePp();
          var effType = m.type;
          try { effType = e.getMoveType(m); } catch (_) {}
          var mName = pm.getName();
          return {
            id: m.id,
            name: mName,
            type: typeName(effType),
            category: catShort(m.category),
            power: m.power > 0 ? m.power : 0,
            accuracy: m.accuracy > 0 ? m.accuracy : 100,
            priority: typeof m.priority === "number" ? m.priority : 0,
            pp: Math.max(0, maxPp - pm.ppUsed),
            seen: Boolean(seenMoveIds[m.id]),
            isHeal: Boolean(HEAL_MOVE_NAMES[mName]),
            isSetup: Boolean(SETUP_MOVE_NAMES[mName])
          };
        });
      } catch (_) {}
      var spd = (isAct && e.getEffectiveStat) ? e.getEffectiveStat(5) : (e.getStat ? e.getStat(5) : 50);
      var eAbName = e.getAbility ? (e.getAbility().name || "") : "";
      var eBag = buildSimBag(items);
      return {
        idx: idx,
        id: e.id,
        name: e.getNameToRender(),
        level: e.level,
        hp: e.hp,
        maxHp: e.getMaxHp(),
        hpPct: Math.round(e.getHpRatio(true) * 100),
        isActive: isAct,
        seen: seen,
        abilityRevealed: revealed,
        ability: eAbName,
        types: e.getTypes({ returnOriginalTypesIfStellar: true }).map(typeName),
        spd: spd,
        status: statusShort(e.status && e.status.effect),
        isBoss: Boolean(e.isBoss && e.isBoss()),
        bossSegments: (e.isBoss && e.isBoss()) ? e.bossSegments : 0,
        bossShields: (e.isBoss && e.isBoss()) ? e.bossSegmentIndex : 0,
        hasSitrus: eBag.berries.sitrus > 0,
        hasReviver: eBag.items.reviver > 0,
        hasStatBerry: (eBag.berries.starf + eBag.berries.liechi + eBag.berries.ganlon + eBag.berries.petaya + eBag.berries.apicot + eBag.berries.salac + eBag.berries.lansat) > 0,
        berries: eBag.berries,
        simItems: eBag.items,
        pinchThresh: eAbName === "Gluttony" ? 0.5 : 0.25,
        cheekPouch: eAbName === "Cheek Pouch",
        unaware: eAbName === "Unaware",
        contrary: eAbName === "Contrary",
        magicGuard: eAbName === "Magic Guard",
        rockHead: eAbName === "Rock Head",
        heldItems: items,
        moves: moves
      };
    });

    // Compute pToE[pIdx][eIdx] and eToP[eIdx][pIdx]
    var pToE = [];
    for (var pi2 = 0; pi2 < alivePlayers.length; pi2++) {
      var pObj = alivePlayers[pi2];
      var pMoveset = pObj.getMoveset ? pObj.getMoveset() : [];
      var rowP = [];
      for (var ei2 = 0; ei2 < aliveEnemies.length; ei2++) {
        var eObj = aliveEnemies[ei2];
        var eRev = eNodes[ei2].abilityRevealed;
        var fairList = [];
        var scoutList = [];
        for (var mi2 = 0; mi2 < pMoveset.length; mi2++) {
          var pm2 = pMoveset[mi2];
          var m2 = pm2 && pm2.getMove ? pm2.getMove() : null;
          if (!m2 || m2.category === 2) continue;
          var maxPp2 = pm2.getMovePp ? pm2.getMovePp() : 10;
          if (maxPp2 - (pm2.ppUsed || 0) <= 0) continue;
          var scRes = safeSimulateMoveDamage(pObj, eObj, m2, false, false);
          var frRes = eRev ? scRes : safeSimulateMoveDamage(pObj, eObj, m2, true, false);
          var meta = pNodes[pi2].moves[mi2] || {};
          var mFx2 = extractMoveEffects(m2);
          if (scRes) {
            var mName2 = meta.name || pm2.getName();
            scoutList.push({
              name: mName2,
              type: meta.type || typeName(m2.type),
              cat: m2.category,
              power: meta.power || 0,
              accuracy: meta.accuracy || 100,
              priority: meta.priority || 0,
              eff: scRes.eff,
              minDmg: scRes.minDmg,
              avgDmg: scRes.avgDmg,
              maxDmg: scRes.maxDmg,
              maxPct: scRes.maxPct,
              curPct: scRes.curPct,
              koText: scRes.koText,
              breaksShield: scRes.breaksShield,
              offDrop: OFF_DROP_MOVES[mName2] || 0,
              failsIfHit: Boolean(FAILS_IF_HIT_MOVES[mName2]),
              statEffects: mFx2.statEffects,
              recoil: mFx2.recoil,
              drain: mFx2.drain
            });
          }
          if (frRes) {
            var mName2f = meta.name || pm2.getName();
            fairList.push({
              name: mName2f,
              type: meta.type || typeName(m2.type),
              cat: m2.category,
              power: meta.power || 0,
              accuracy: meta.accuracy || 100,
              priority: meta.priority || 0,
              eff: frRes.eff,
              minDmg: frRes.minDmg,
              avgDmg: frRes.avgDmg,
              maxDmg: frRes.maxDmg,
              maxPct: frRes.maxPct,
              curPct: frRes.curPct,
              koText: frRes.koText,
              breaksShield: frRes.breaksShield,
              offDrop: OFF_DROP_MOVES[mName2f] || 0,
              failsIfHit: Boolean(FAILS_IF_HIT_MOVES[mName2f]),
              statEffects: mFx2.statEffects,
              recoil: mFx2.recoil,
              drain: mFx2.drain
            });
          }
        }
        rowP.push({ fair: fairList, scout: scoutList });
      }
      pToE.push(rowP);
    }

    var eToP = [];
    for (var ei3 = 0; ei3 < aliveEnemies.length; ei3++) {
      var eObj3 = aliveEnemies[ei3];
      var eMoveset3 = eObj3.getMoveset ? eObj3.getMoveset() : [];
      var rowE = [];
      for (var pi3 = 0; pi3 < alivePlayers.length; pi3++) {
        var pObj3 = alivePlayers[pi3];
        var scoutMoves = [];
        for (var mi3 = 0; mi3 < eMoveset3.length; mi3++) {
          var pm3 = eMoveset3[mi3];
          var m3 = pm3 && pm3.getMove ? pm3.getMove() : null;
          if (!m3 || m3.category === 2) continue;
          var maxPp3 = pm3.getMovePp ? pm3.getMovePp() : 10;
          if (maxPp3 - (pm3.ppUsed || 0) <= 0) continue;
          var dRes = safeSimulateMoveDamage(eObj3, pObj3, m3, false, false);
          var meta3 = eNodes[ei3].moves[mi3] || {};
          if (dRes) {
            var mName3 = meta3.name || pm3.getName();
            var mFx3 = extractMoveEffects(m3);
            scoutMoves.push({
              name: mName3,
              type: meta3.type || typeName(m3.type),
              cat: m3.category,
              power: meta3.power || 0,
              accuracy: meta3.accuracy || 100,
              priority: meta3.priority || 0,
              seen: Boolean(meta3.seen),
              eff: dRes.eff,
              minDmg: dRes.minDmg,
              avgDmg: dRes.avgDmg,
              maxDmg: dRes.maxDmg,
              maxPct: dRes.maxPct,
              curPct: dRes.curPct,
              koText: dRes.koText,
              offDrop: OFF_DROP_MOVES[mName3] || 0,
              failsIfHit: Boolean(FAILS_IF_HIT_MOVES[mName3]),
              statEffects: mFx3.statEffects,
              recoil: mFx3.recoil,
              drain: mFx3.drain
            });
          }
        }
        var estStabs = estimateFairStabThreats(eObj3, pObj3);
        rowE.push({ scout: scoutMoves, estStabs: estStabs });
      }
      eToP.push(rowE);
    }

    // Trainer switch prediction (using PokéRogue's exact matchup score + switch threshold)
    var trainerSwitch = null;
    if (isTrainer && aliveEnemies.length > 1) {
      var actEIdx = 0;
      for (var ae = 0; ae < eNodes.length; ae++) { if (eNodes[ae].isActive) { actEIdx = ae; break; } }
      var actPIdx = 0;
      for (var ap = 0; ap < pNodes.length; ap++) { if (pNodes[ap].isActive) { actPIdx = ap; break; } }
      var curScore = computePureMatchupScore(aliveEnemies[actEIdx], alivePlayers[actPIdx]);
      var benchScores = [];
      for (var be = 0; be < aliveEnemies.length; be++) {
        if (be === actEIdx) continue;
        benchScores.push({
          enemyIdx: be,
          name: eNodes[be].name,
          seen: eNodes[be].seen,
          score: computePureMatchupScore(aliveEnemies[be], alivePlayers[actPIdx])
        });
      }
      benchScores.sort(function (a, b) { return b.score - a.score; });
      var swCounter = currentBattle.enemySwitchCounter || 0;
      var isBossTr = Boolean(currentBattle.trainer && currentBattle.trainer.config && currentBattle.trainer.config.isBoss);
      var w = 1 - (swCounter > 0 ? Math.pow(0.1, 1 / swCounter) : 0);
      var threshold = curScore * (isBossTr ? 2 : 3);
      var topBench = benchScores[0] || null;
      var actEnemyObj = aliveEnemies[actEIdx];
      var trapped = Boolean(actEnemyObj && actEnemyObj.isTrapped && actEnemyObj.isTrapped());
      var queued = Boolean(actEnemyObj && actEnemyObj.getMoveQueue && actEnemyObj.getMoveQueue().length > 0);
      var switchLikely = Boolean(!trapped && !queued && topBench && (topBench.score * w) >= threshold && threshold > 0);
      trainerSwitch = {
        curScore: curScore,
        switchLikely: switchLikely,
        isBossTrainer: isBossTr,
        enemySwitchCounter: swCounter,
        damperPct: Math.round(w * 100),
        trapped: trapped,
        topBench: topBench,
        benchScores: benchScores
      };
    }

    cachedPlanKey = planKey;
    cachedPlan = {
      sig: planKey,
      trickRoom: trickRoom,
      isTrainer: isTrainer,
      isDouble: Boolean(currentBattle.double),
      berryPouchPct: berryPouchPct,
      playerHazards: { stealthRock: playerStealthRock, spikes: playerSpikes },
      players: pNodes,
      enemies: eNodes,
      pToE: pToE,
      eToP: eToP,
      trainerSwitch: trainerSwitch
    };
    return cachedPlan;
  }

  function buildClassicBossPrep(party, wave) {
    var checks = [];
    var rayIce = [], rayFairy = [], rayDragon = [], rayResists = [];
    var etOffense = [], etFairy = [], etSteel = [], etDual = [], etDot = [], etDebuff = [];
    var maxSpd = 0, fastestName = "";

    for (var i = 0; i < party.length; i++) {
      var p = party[i];
      if (!p) continue;
      var name = p.getNameToRender();
      var types = p.getTypes ? p.getTypes({ returnOriginalTypesIfStellar: true }).map(typeName) : [];
      var spd = p.getStat ? p.getStat(5) : 0;
      if (spd > maxSpd) { maxSpd = spd; fastestName = name; }

      var isFairy = types.indexOf("FAIRY") >= 0;
      var isSteel = types.indexOf("STEEL") >= 0;
      if (isFairy && isSteel) etDual.push(name);
      if (isFairy) { etFairy.push(name); rayResists.push(name + " (Fairy)"); }
      if (isSteel) { etSteel.push(name); rayResists.push(name + " (Steel)"); }

      var moves = p.getMoveset ? p.getMoveset() : [];
      for (var mi = 0; mi < moves.length; mi++) {
        var pm = moves[mi];
        var m = pm && pm.getMove ? pm.getMove() : null;
        if (!m) continue;
        var mName = pm.getName();
        var mType = typeName(p.getMoveType ? p.getMoveType(m) : m.type);
        if (m.category !== 2) {
          if (mType === "ICE") rayIce.push(name + " (" + mName + ")");
          if (mType === "FAIRY") rayFairy.push(name + " (" + mName + ")");
          if (mType === "DRAGON") rayDragon.push(name + " (" + mName + ")");
          if (mType === "GROUND" || mType === "PSYCHIC" || mType === "ICE" || mType === "DRAGON") {
            etOffense.push(name + " (" + mName + ")");
          }
        }
        if (DOT_MOVE_NAMES[mName]) etDot.push(name + " (" + mName + ")");
        if (DEBUFF_MOVE_NAMES[mName]) etDebuff.push(name + " (" + mName + ")");
      }
    }

    function dedup(arr) {
      var out = [], seen = Object.create(null);
      for (var k = 0; k < arr.length; k++) {
        if (!seen[arr[k]]) { seen[arr[k]] = true; out.push(arr[k]); }
      }
      return out.slice(0, 4);
    }

    if (wave <= 195) {
      var targetWave = wave <= 145 ? 145 : 195;
      var spdBench = targetWave === 145 ? 240 : 330;
      var raySe = dedup(rayIce.concat(rayFairy, rayDragon));
      checks.push({
        boss: "W" + targetWave + " Mega Rayquaza",
        inWaves: targetWave - wave,
        note: "Delta Stream removes Flying weaknesses (Ice = 2×, Rock/Electric = 1×)",
        items: [
          { ok: raySe.length > 0, label: "2× Coverage (Ice/Fairy/Dragon)", detail: raySe.length > 0 ? raySe.join(", ") : "None yet — look for Ice Beam / Moonblast / Dragon Claw" },
          { ok: rayResists.length > 0, label: "Dragon / Flying Pivot", detail: rayResists.length > 0 ? dedup(rayResists).join(", ") : "No Fairy or Steel resist yet" },
          { ok: maxSpd >= spdBench, label: "Speed Benchmark (~" + spdBench + ")", detail: "Fastest: " + fastestName + " (" + maxSpd + " Spd)" }
        ]
      });
    }

    checks.push({
      boss: "W200 Eternatus (Phase 1 & E-Max)",
      inWaves: Math.max(0, 200 - wave),
      note: "Poison/Dragon · Moves: Eternabeam/Dynamax Cannon, Sludge Bomb, Flamethrower, Recover",
      items: [
        { ok: etOffense.length > 0, label: "2× Offense (Ground/Psychic/Ice/Dragon)", detail: etOffense.length > 0 ? dedup(etOffense).join(", ") : "None yet" },
        { ok: etDual.length > 0 || (etFairy.length > 0 && etSteel.length > 0), warn: etFairy.length > 0 || etSteel.length > 0, label: "Fairy + Steel Pivot Core", detail: etDual.length > 0 ? ("Dual immune: " + dedup(etDual).join(", ")) : ((etFairy.length ? "Fairy: " + dedup(etFairy).join(", ") : "No Fairy (0× Dragon)") + " · " + (etSteel.length ? "Steel: " + dedup(etSteel).join(", ") : "No Steel (0× Poison)")) },
        { ok: etDot.length > 0, label: "Phase 2 DoT (Leech Seed/Salt Cure/Curse)", detail: etDot.length > 0 ? dedup(etDot).join(", ") : "None yet — hugely helps against E-Max shields" },
        { ok: etDebuff.length > 0, warn: true, label: "SpA / Accuracy / Stat Control", detail: etDebuff.length > 0 ? dedup(etDebuff).join(", ") : "Optional (Snarl, Eerie Impulse, Mud-Slap, Haze)" }
      ]
    });

    return checks;
  }

  function serializeEnemy(scene, enemy, activePlayers, isTrainer, activeEnemyCount, hasIvScanner) {
    var revealed = Boolean(enemy.waveData && enemy.waveData.abilityRevealed);
    var effSpd = enemy.getEffectiveStat ? enemy.getEffectiveStat(5) : 0;
    var typeChart = computeTypeChart(enemy, revealed);
    var caught = false;
    try {
      var rootId = enemy.species.getRootSpeciesId();
      caught = Boolean(scene.gameData && scene.gameData.dexData && scene.gameData.dexData[rootId] && scene.gameData.dexData[rootId].caughtAttr);
    } catch (_) {}

    var playerMatchups = activePlayers.map(function (player) {
      var pSpd = player.getEffectiveStat ? player.getEffectiveStat(5) : 0;
      var speedCompare = pSpd > effSpd ? "FASTER" : pSpd < effSpd ? "SLOWER" : "TIE";
      var moves = player.getMoveset().map(function (pm) {
        var m = pm.getMove();
        var maxPp = pm.getMovePp();
        var effType = m.type;
        try { effType = player.getMoveType(m); } catch (_) {}
        var effectiveness = 1;
        try {
          if (m.category !== 2) {
            effectiveness = enemy.getMoveEffectiveness(player, m, !revealed, true);
          }
        } catch (_) {
          try { effectiveness = enemy.getAttackTypeEffectiveness(effType, { source: player, simulated: true, move: m }); } catch (_) {}
        }
        var damageText = computeDamagePreview(player, enemy, m, revealed);
        return {
          name: pm.getName(),
          type: typeName(effType),
          category: catShort(m.category),
          power: m.power > 0 ? m.power : 0,
          accuracy: m.accuracy > 0 ? m.accuracy : 0,
          pp: Math.max(0, maxPp - pm.ppUsed),
          maxPp: maxPp,
          effectiveness: effectiveness,
          damageText: damageText
        };
      });
      return { playerName: player.getNameToRender(), playerSpd: pSpd, speedCompare: speedCompare, moves: moves };
    });

    return {
      name: enemy.getNameToRender(),
      speciesId: enemy.species ? enemy.species.speciesId : 0,
      level: enemy.level,
      hp: enemy.hp,
      maxHp: enemy.getMaxHp(),
      hpPct: Math.round(enemy.getHpRatio(true) * 100),
      isBoss: Boolean(enemy.isBoss && enemy.isBoss()),
      bossSegments: (enemy.isBoss && enemy.isBoss()) ? enemy.bossSegments : 0,
      bossShields: (enemy.isBoss && enemy.isBoss()) ? enemy.bossSegmentIndex : 0,
      isShiny: Boolean(enemy.isShiny && enemy.isShiny()),
      variant: enemy.variant || 0,
      isFused: Boolean(enemy.isFusion && enemy.isFusion()),
      isTera: Boolean(enemy.isTerastallized),
      teraType: typeName(enemy.getTeraType ? enemy.getTeraType() : -1),
      types: enemy.getTypes({ returnOriginalTypesIfStellar: true }).map(typeName),
      status: statusShort(enemy.status && enemy.status.effect),
      ability: revealed ? (enemy.getAbility().name || "Unknown") : "Unrevealed",
      abilityRevealed: revealed,
      possibleAbilities: revealed ? [] : getPossibleAbilityNames(enemy),
      nature: NATURES[enemy.getNature ? enemy.getNature() : 0] || "Hardy",
      baseCatchRate: (enemy.species && enemy.species.catchRate) ? enemy.species.catchRate : 45,
      catchRates: computeCatchRates(scene, enemy, isTrainer, activeEnemyCount),
      effectiveStats: {
        atk: enemy.getEffectiveStat ? enemy.getEffectiveStat(1) : 0,
        def: enemy.getEffectiveStat ? enemy.getEffectiveStat(2) : 0,
        spAtk: enemy.getEffectiveStat ? enemy.getEffectiveStat(3) : 0,
        spDef: enemy.getEffectiveStat ? enemy.getEffectiveStat(4) : 0,
        spd: effSpd
      },
      statStages: getStatStages(enemy),
      caught: caught,
      heldItems: serializeHeldItems(enemy),
      catchValue: isTrainer ? null : computeCatchValue(scene, enemy, hasIvScanner),
      typeChart: typeChart,
      playerMatchups: playerMatchups
    };
  }

  function serializePartyMember(p, activeIds) {
    var chart = computeTypeChart(p, true);
    return {
      name: p.getNameToRender(),
      speciesId: p.species ? p.species.speciesId : 0,
      level: p.level,
      hp: p.hp,
      maxHp: p.getMaxHp(),
      hpPct: Math.round(p.getHpRatio(true) * 100),
      isFainted: Boolean(p.isFainted && p.isFainted()),
      isActive: Boolean(activeIds[p.id]),
      isShiny: Boolean(p.isShiny && p.isShiny()),
      isFused: Boolean(p.isFusion && p.isFusion()),
      isTera: Boolean(p.isTerastallized),
      teraType: typeName(p.getTeraType ? p.getTeraType() : -1),
      types: p.getTypes({ returnOriginalTypesIfStellar: true }).map(typeName),
      status: statusShort(p.status && p.status.effect),
      ability: p.getAbility ? p.getAbility().name : "",
      passiveAbility: p.getPassiveAbility ? p.getPassiveAbility().name : "",
      hasPassive: Boolean(p.hasPassive && p.hasPassive()),
      nature: NATURES[p.getNature ? p.getNature() : 0] || "Hardy",
      stats: {
        hp: p.getMaxHp(),
        atk: p.getStat(1),
        def: p.getStat(2),
        spAtk: p.getStat(3),
        spDef: p.getStat(4),
        spd: p.getStat(5)
      },
      statStages: getStatStages(p),
      moves: serializeMoves(p),
      heldItems: serializeHeldItems(p),
      quadWeak: chart.quadWeak,
      weak: chart.weak
    };
  }

  var lastPayloadJson = "";
  var cachedBiomeGraph = [];
  var lastGraphTimeOfDay = null;
  var lastDexCaughtCount = -2;
  var lastGraphHasSpecies = false;

  function buildSnapshot() {
    var scene = window.__pkrScene;
    if (!scene) return null;

    var arena = scene.arena;
    var timeOfDay = (arena && arena.getTimeOfDay) ? arena.getTimeOfDay() : 1;
    var biomeId = (arena && typeof arena.biomeId === "number") ? arena.biomeId : 0;
    var dexCaughtCount = countDexCaught(scene);

    var hasBiomes = Boolean(window.__pkrBiomes && window.__pkrBiomes.size > 0);
    var hasSpecies = Boolean(window.__pkrSpecies);
    if (
      hasBiomes && (
        cachedBiomeGraph.length === 0
        || (hasSpecies && !lastGraphHasSpecies)
        || lastGraphTimeOfDay !== timeOfDay
        || lastDexCaughtCount !== dexCaughtCount
      )
    ) {
      var g = buildBiomeGraph(scene, timeOfDay);
      if (g.length > 0) {
        cachedBiomeGraph = g;
        lastGraphTimeOfDay = timeOfDay;
        lastDexCaughtCount = dexCaughtCount;
        lastGraphHasSpecies = hasSpecies;
      }
    }
    var biomeGraph = cachedBiomeGraph.length > 0 ? cachedBiomeGraph : undefined;

    var currentBattle = scene.currentBattle;
    var isTitle = Boolean(window.gameInfo && window.gameInfo.gameMode === "Title") || !currentBattle;
    var hasBattle = Boolean(currentBattle && typeof currentBattle.waveIndex === "number" && !isTitle);

    if (!hasBattle) {
      return {
        screen: isTitle ? "title" : "menu",
        run: {
          gameMode: "PokéRogue Live",
          biomeId: biomeId,
          biomeName: BIOME_NAMES[biomeId] || "Town",
          timeOfDay: TIME_NAMES[String(timeOfDay)] || "Day"
        },
        battle: null,
        shop: { active: false, rerollCost: -1, rewards: [], shopItems: [] },
        party: [],
        biomeGraph: biomeGraph
      };
    }

    var party = scene.getPlayerParty ? scene.getPlayerParty() : [];
    var activePlayers = (scene.getPlayerField ? scene.getPlayerField(true) : []).filter(function (p) { return p && !p.isFainted(); });
    var activeEnemies = (scene.getEnemyField ? scene.getEnemyField(true) : []).filter(function (e) { return e && !e.isFainted(); });
    var activeIds = Object.create(null);
    for (var ai = 0; ai < activePlayers.length; ai++) activeIds[activePlayers[ai].id] = true;

    var wave = currentBattle.waveIndex || 0;
    var gm = scene.gameMode || {};
    var isClassic = Boolean(gm.isClassic);
    var isEndless = Boolean(gm.isEndless);
    var isDaily = Boolean(gm.isDaily);
    var biomeLen = gm.hasShortBiomes ? 5 : 10;
    var waveInBiome = wave > 0 ? ((wave - 1) % biomeLen) + 1 : 0;

    var luck = (window.gameInfo && typeof window.gameInfo.luck === "number" && window.gameInfo.luck >= 0)
      ? window.gameInfo.luck : getPartyLuck(party);

    var wType = arena ? (arena.weatherType || 0) : 0;
    var tType = arena ? (arena.terrainType || 0) : 0;
    var weather = wType ? { name: WEATHERS[wType] || "Weather", turns: (arena.weather && arena.weather.turnsLeft) || 0 } : null;
    var terrain = tType ? { name: TERRAINS[tType] || "Terrain", turns: (arena.terrain && arena.terrain.turnsLeft) || 0 } : null;

    var arenaTags = [];
    try {
      var tags = (arena && arena.tags) || [];
      for (var ti = 0; ti < tags.length; ti++) {
        var tg = tags[ti];
        var side = tg.side === 1 ? "YOU" : tg.side === 2 ? "FOE" : "BOTH";
        var lbl = formatLabel(tg.tagType);
        if (lbl) arenaTags.push({ name: lbl, side: side, turns: tg.turnCount || 0 });
      }
    } catch (_) {}

    var runModifiers = [];
    var hasMap = false;
    var hasIvScanner = false;
    try {
      var mods = scene.modifiers || [];
      for (var mi = 0; mi < mods.length; mi++) {
        var md = mods[mi];
        if (!md || typeof md.pokemonId === "number") continue;
        var mName = md.type && md.type.name;
        if (mName) {
          if (mName === "Map") hasMap = true;
          if (mName === "IV Scanner") hasIvScanner = true;
          runModifiers.push({ name: mName, count: md.getStackCount ? md.getStackCount() : (md.stackCount || 1) });
        }
      }
    } catch (_) {}

    var pokeballs = BALL_DEFS.map(function (b) {
      return { type: b.type, shortName: b.shortName, count: Number((scene.pokeballCounts && scene.pokeballCounts[b.type]) || 0) };
    });

    var isTrainer = currentBattle.battleType === 1;
    var shop = serializeShopState(scene, party);

    var enemyParty = currentBattle.enemyParty || activeEnemies;
    var activeEnemyIds = Object.create(null);
    for (var aei = 0; aei < activeEnemies.length; aei++) activeEnemyIds[activeEnemies[aei].id] = true;
    var seenEnemyIds = currentBattle.seenEnemyPartyMemberIds;
    var enemyRoster = enemyParty.map(function (ep) {
      var isAct = Boolean(activeEnemyIds[ep.id]);
      var seen = Boolean(isAct || (seenEnemyIds && seenEnemyIds.has && seenEnemyIds.has(ep.id)));
      return {
        id: ep.id,
        name: ep.getNameToRender(),
        level: ep.level,
        hp: ep.hp,
        maxHp: ep.getMaxHp(),
        hpPct: Math.round(ep.getHpRatio(true) * 100),
        isFainted: Boolean((ep.isFainted && ep.isFainted()) || ep.hp <= 0),
        isActive: isAct,
        seen: seen,
        types: ep.getTypes({ returnOriginalTypesIfStellar: true }).map(typeName)
      };
    });

    var trickRoom = false;
    for (var tri = 0; tri < arenaTags.length; tri++) {
      if (arenaTags[tri].name.toLowerCase().indexOf("trick room") >= 0) trickRoom = true;
    }

    var plan = buildBattlePlan(scene, currentBattle, party, activeIds, enemyParty, activeEnemyIds, isTrainer, trickRoom, wType, tType, arenaTags);
    var bossPrep = isClassic ? buildClassicBossPrep(party, wave) : null;

    return {
      screen: "battle",
      run: {
        gameMode: gm.getName ? gm.getName() : "Run",
        isClassic: isClassic,
        isEndless: isEndless,
        isDaily: isDaily,
        wave: wave,
        maxWaves: isClassic ? 200 : isDaily ? 50 : null,
        waveInBiome: waveInBiome,
        biomeLen: biomeLen,
        money: scene.money || 0,
        luck: luck,
        luckTier: luckTierString(luck),
        hasMap: hasMap,
        hasIvScanner: hasIvScanner,
        biomeId: biomeId,
        biomeName: BIOME_NAMES[biomeId] || ("Biome #" + biomeId),
        timeOfDay: TIME_NAMES[String(timeOfDay)] || "Day",
        nextMilestone: getNextMilestone(wave, isClassic),
        weather: weather,
        terrain: terrain,
        arenaTags: arenaTags,
        modifiers: runModifiers,
        pokeballs: pokeballs
      },
      battle: {
        isDouble: Boolean(currentBattle.double),
        isTrainer: isTrainer,
        isMystery: currentBattle.battleType === 3,
        trainerName: currentBattle.trainer
          ? (currentBattle.trainer.getName
              ? (currentBattle.trainer.getName(undefined, true) || currentBattle.trainer.getName() || "")
              : (currentBattle.trainer.getNameToRender ? currentBattle.trainer.getNameToRender() : ""))
          : "",
        enemyRoster: enemyRoster,
        enemies: activeEnemies.map(function (e) { return serializeEnemy(scene, e, activePlayers, isTrainer, activeEnemies.length, hasIvScanner); })
      },
      plan: plan,
      bossPrep: bossPrep,
      shop: shop,
      party: party.map(function (p) { return serializePartyMember(p, activeIds); }),
      biomeGraph: biomeGraph
    };
  }

  setInterval(function () {
    try {
      syncTextInputState();
      var snap = buildSnapshot();
      if (!snap) return;
      window.__lastCompanionState = snap;
      var json = JSON.stringify(snap);
      if (json !== lastPayloadJson) {
        lastPayloadJson = json;
        if (window.DuoBridge && typeof window.DuoBridge.updateState === "function") {
          window.DuoBridge.updateState(json);
        }
      }
    } catch (_) {}
  }, 300);

  console.log("[DuoHook] Installed on " + window.location.origin);
})();
