"use strict";

const tokenActivity = (() => {
  const root = document.getElementById("activity");
  const grid = document.getElementById("activity-grid");
  const months = document.getElementById("activity-months");
  const readout = document.getElementById("activity-value");
  const viewport = root.querySelector(".activity-scroll");
  const oneDay = 86400000;
  const dateKey = (time) => new Date(time).toISOString().slice(0, 10);
  const weekday = (time) => (new Date(time).getUTCDay() + 6) % 7;
  const format = new Intl.NumberFormat("zh-CN");
  let totals, first, last, version, mode = "day";

  function draw(scrollToLatest) {
    // Keep a couple of weeks of context before the first observation.
    const end = new Date(last);
    const limit = Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 11, 1);
    const contextMonday = first - (7 + weekday(first)) * oneDay;
    const start = Math.max(limit, contextMonday);
    const monday = start - weekday(start) * oneDay;
    const weeks = 1 + Math.floor((last - monday) / (7 * oneDay));
    const compactCard = weeks <= 13;
    root.classList.toggle("activity-short", compactCard);
    root.classList.toggle("activity-weekly", mode === "week");
    const rangeFormat = new Intl.DateTimeFormat("zh-CN", {
      month: "short", day: "numeric", timeZone: "UTC",
      ...(dateKey(first).slice(0, 4) !== dateKey(last).slice(0, 4) && {year: "numeric"}),
    });
    document.getElementById("activity-range").textContent =
      "全平台 · " + rangeFormat.formatRange(first, last);
    const entries = [];
    const labels = document.createDocumentFragment();
    let cumulative = 0;
    for (let week = monday; week <= last; week += 7 * oneDay) {
      const column = 1 + (week - monday) / (7 * oneDay);
      let weekly = 0, known = 0, days = 0;
      for (let row = 1; row <= 7; row++) {
        const time = week + (row - 1) * oneDay;
        if (time < start || time > last) continue;
        const date = dateKey(time);
        if ((time === start || (row === 1 && Number(date.slice(-2)) <= 7)) &&
            (!labels.lastChild || column - Number(labels.lastChild.style.gridColumnStart) >= 2)) {
          const label = document.createElement("span");
          label.style.gridColumn = column;
          label.textContent = Number(date.slice(5, 7)) + "月";
          labels.append(label);
        }
        days++;
        const amount = totals[date];
        if (amount !== undefined) {
          known++;
          weekly += amount;
          cumulative += amount;
        }
        if (mode !== "week") {
          const value = mode === "total" && amount !== undefined ? cumulative : amount;
          entries.push({column, row, value, label: date + (mode === "total" ? " · 已记录累计" : "")});
        }
      }
      if (mode === "week") {
        const range = dateKey(Math.max(week, start)) + " 至 " + dateKey(Math.min(week + 6 * oneDay, last));
        entries.push({column, row: 1, partial: known < days, value: known ? weekly : undefined,
          label: known && known < days ? range + " · 已记录 " + known + " 天" : range});
      }
    }
    const maximum = Math.max(0, ...entries.map((entry) => entry.value || 0));
    const cells = document.createDocumentFragment();
    for (const {column, row, value, label} of entries) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.tabIndex = -1;
      cell.style.gridColumn = column;
      cell.style.gridRow = row;
      cell.dataset.level = value === undefined ? "missing" : value === 0 ? "0" :
        String(Math.ceil(4 * Math.sqrt(value / maximum)));
      cell.title = label + " · " + (value === undefined ? "未采集" : format.format(value) + " Token");
      cell.setAttribute("aria-label", cell.title);
      cells.append(cell);
    }
    root.style.setProperty("--weeks", weeks);
    const summary = root.querySelector(".activity-sum");
    summary.hidden = !compactCard;
    summary.querySelector("strong").textContent = compact(cumulative);
    summary.title = format.format(cumulative) + " Token";
    root.querySelector(".activity-missing-key").hidden = !entries.some(entry =>
      entry.value === undefined || entry.partial);
    grid.replaceChildren(cells);
    months.replaceChildren(labels);
    const latest = grid.lastElementChild;
    latest.tabIndex = 0;
    readout.textContent = latest.title;
    if (scrollToLatest) requestAnimationFrame(() => { viewport.scrollLeft = viewport.scrollWidth; });
  }

  root.querySelector(".activity-modes").addEventListener("click", (event) => {
    const next = event.target.closest("[data-mode]");
    if (!next || next.dataset.mode === mode) return;
    mode = next.dataset.mode;
    for (const item of next.parentElement.children)
      item.setAttribute("aria-pressed", String(item === next));
    draw(false);
  });
  function inspect(event) {
    const cell = event.target.closest("button");
    if (!cell) return;
    readout.textContent = cell.title;
    if (event.type === "focusin" || event.type === "click") {
      grid.querySelector('[tabindex="0"]').tabIndex = -1;
      cell.tabIndex = 0;
    }
  }
  for (const type of ["pointerover", "focusin", "click"]) grid.addEventListener(type, inspect);
  grid.addEventListener("keydown", (event) => {
    const stride = mode === "week" ? 1 : 7;
    const delta = {ArrowLeft: -stride, ArrowRight: stride, ArrowUp: -1, ArrowDown: 1}[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    const index = Array.prototype.indexOf.call(grid.children, event.target);
    grid.children[Math.max(0, Math.min(grid.childElementCount - 1, index + delta))].focus();
  });

  return {
    get ready() { return Boolean(totals); },
    install(data) {
      if (totals && data.version && data.version === version) return;
      version = data.version;
      const nextLast = Date.parse(day(data.end - 1));
      // Old public home feeds contain only identified users. Wait for their full dataset.
      let next = data.dailyActivity;
      if (!next && !data.peopleOnly) {
        next = {};
        for (let time = Date.parse(day(data.start)); time <= nextLast; time += oneDay) next[dateKey(time)] = 0;
        for (const row of data.rows) next[row[0]] += row[10];
      }
      const changedDate = last !== nextLast || !totals;
      last = nextLast;
      const end = new Date(last);
      const limit = dateKey(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 11, 1));
      const earliest = Object.keys(next || {}).filter(date => date >= limit && date <= dateKey(last)).sort()[0];
      totals = earliest ? next : undefined;
      first = earliest ? Date.parse(earliest) : undefined;
      if (totals) draw(changedDate);
    },
  };
})();
