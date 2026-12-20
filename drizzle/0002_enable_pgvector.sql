-- Article embeddings are stored as pgvector vectors. Neon and the CI image
-- (pgvector/pgvector) ship the extension; this turns it on in the database.
CREATE EXTENSION IF NOT EXISTS vector;
