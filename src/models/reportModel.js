import { pool } from '../config/db.js';

export const ReportModel = {
  async getLibraryStats() {
    const query = `
      SELECT
        (SELECT COUNT(*)::int FROM books) AS total_books,
        (SELECT COUNT(*)::int FROM authors) AS total_authors,
        (SELECT COUNT(*)::int FROM categories) AS total_categories,
        (
          SELECT COUNT(*)::int
          FROM loans
          WHERE return_date IS NULL
            AND COALESCE(status, 'BORROWED') <> 'RETURNED'
        ) AS total_borrowed_books
    `;

    const result = await pool.query(query);
    return result.rows[0];
  }
};