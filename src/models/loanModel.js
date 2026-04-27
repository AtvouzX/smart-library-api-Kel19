import { pool } from '../config/db.js';

export const LoanModel = {
  async createLoan(book_id, member_id, due_date) {
    const client = await pool.connect(); // Menggunakan client untuk transaksi
    try {
      await client.query('BEGIN'); // Mulai transaksi database

      // 1. Cek ketersediaan buku
      const bookCheck = await client.query('SELECT available_copies FROM books WHERE id = $1', [book_id]);
      if (bookCheck.rows[0].available_copies <= 0) {
        throw new Error('Buku sedang tidak tersedia (stok habis).');
      }

      // 2. Kurangi stok buku
      await client.query('UPDATE books SET available_copies = available_copies - 1 WHERE id = $1', [book_id]);

      // 3. Catat transaksi peminjaman
      const loanQuery = `
        INSERT INTO loans (book_id, member_id, due_date) 
        VALUES ($1, $2, $3) RETURNING *
      `;
      const result = await client.query(loanQuery, [book_id, member_id, due_date]);

      await client.query('COMMIT'); // Simpan semua perubahan
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK'); // Batalkan jika ada error
      throw error;
    } finally {
      client.release();
    }
  },

  async getAllLoans() {
    const query = `
      SELECT l.*, b.title as book_title, m.full_name as member_name 
      FROM loans l
      JOIN books b ON l.book_id = b.id
      JOIN members m ON l.member_id = m.id
    `;
    const result = await pool.query(query);
    return result.rows;
  },

  async returnBook(loan_id) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const loanCheck = await client.query(
        'SELECT id, book_id, status FROM loans WHERE id = $1 FOR UPDATE',
        [loan_id]
      );

      if (loanCheck.rows.length === 0) {
        throw new Error('Loan not found');
      }

      const loan = loanCheck.rows[0];
      if (loan.status === 'RETURNED') {
        throw new Error('Book already returned');
      }

      const updatedLoan = await client.query(
        `
          UPDATE loans
          SET status = 'RETURNED',
              return_date = NOW()
          WHERE id = $1
          RETURNING *
        `,
        [loan_id]
      );

      const updatedBook = await client.query(
        `
          UPDATE books
          SET available_copies = available_copies + 1
          WHERE id = $1
            AND available_copies < total_copies
          RETURNING *
        `,
        [loan.book_id]
      );

      // If stock increment fails, rollback and report as failed return process.
      if (updatedBook.rowCount === 0) {
        throw new Error('Failed to update book stock');
      }

      await client.query('COMMIT');
      return {
        loan: updatedLoan.rows[0],
        book: updatedBook.rows[0]
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async getTopBorrowers() {
    const query = `
      WITH member_loan_totals AS (
        SELECT l.member_id, COUNT(*)::int AS total_loans
        FROM loans l
        GROUP BY l.member_id
      ),
      favorite_books AS (
        SELECT
          l.member_id,
          l.book_id,
          COUNT(*)::int AS borrowed_count
        FROM loans l
        GROUP BY l.member_id, l.book_id
      ),
      ranked_favorite_books AS (
        SELECT
          fb.*,
          ROW_NUMBER() OVER (
            PARTITION BY fb.member_id
            ORDER BY fb.borrowed_count DESC, fb.book_id ASC
          ) AS rn
        FROM favorite_books fb
      ),
      latest_loans AS (
        SELECT
          l.*,
          ROW_NUMBER() OVER (
            PARTITION BY l.member_id
            ORDER BY l.id DESC
          ) AS rn
        FROM loans l
      )
      SELECT
        m.id AS member_id,
        m.full_name,
        m.email,
        m.member_type,
        mlt.total_loans,
        ll.due_date AS last_loan_date,
        json_build_object(
          'title', bf.title,
          'times_borrowed', rfb.borrowed_count
        ) AS favorite_book
      FROM member_loan_totals mlt
      JOIN members m ON m.id = mlt.member_id
      LEFT JOIN ranked_favorite_books rfb ON rfb.member_id = mlt.member_id AND rfb.rn = 1
      LEFT JOIN books bf ON bf.id = rfb.book_id
      LEFT JOIN latest_loans ll ON ll.member_id = mlt.member_id AND ll.rn = 1
      ORDER BY mlt.total_loans DESC, mlt.member_id ASC
      LIMIT 3
    `;

    const result = await pool.query(query);
    return result.rows;
  }
};
