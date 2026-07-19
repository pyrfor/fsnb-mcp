CREATE TABLE IF NOT EXISTS rates (
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  unit_name TEXT,
  section TEXT NOT NULL,
  base_type TEXT NOT NULL,
  content_text TEXT,
  source_order TEXT NOT NULL,
  source_edition TEXT NOT NULL,
  price_level TEXT NOT NULL,
  effective_date TEXT,
  retrieved_at TEXT NOT NULL,
  source_url TEXT NOT NULL,
  PRIMARY KEY (code, base_type)
);

CREATE TABLE IF NOT EXISTS resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_code TEXT NOT NULL,
  work_base_type TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('labor', 'machines', 'materials')),
  resource_code TEXT NOT NULL,
  resource_name TEXT,
  unit TEXT NOT NULL,
  qty_per_unit REAL NOT NULL,
  FOREIGN KEY (work_code, work_base_type) REFERENCES rates(code, base_type)
);

CREATE INDEX IF NOT EXISTS idx_resources_work ON resources(work_code, work_base_type);
CREATE INDEX IF NOT EXISTS idx_rates_code ON rates(code);
CREATE INDEX IF NOT EXISTS idx_rates_base_type ON rates(base_type);

-- ФСБЦ materials/machines catalogs (not norms)
CREATE TABLE IF NOT EXISTS resources_catalog (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  category TEXT NOT NULL,
  provenance TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS manifest (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS rates_fts USING fts5(
  code,
  name,
  content_text,
  content='rates',
  content_rowid='rowid',
  tokenize='unicode61'
);

CREATE TRIGGER IF NOT EXISTS rates_ai AFTER INSERT ON rates BEGIN
  INSERT INTO rates_fts(rowid, code, name, content_text) VALUES (new.rowid, new.code, new.name, new.content_text);
END;

CREATE TRIGGER IF NOT EXISTS rates_ad AFTER DELETE ON rates BEGIN
  INSERT INTO rates_fts(rates_fts, rowid, code, name, content_text) VALUES ('delete', old.rowid, old.code, old.name, old.content_text);
END;

CREATE TRIGGER IF NOT EXISTS rates_au AFTER UPDATE ON rates BEGIN
  INSERT INTO rates_fts(rates_fts, rowid, code, name, content_text) VALUES ('delete', old.rowid, old.code, old.name, old.content_text);
  INSERT INTO rates_fts(rowid, code, name, content_text) VALUES (new.rowid, new.code, new.name, new.content_text);
END;
