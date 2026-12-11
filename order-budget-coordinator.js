/**
 * Atomic order + budget reservation coordinator.
 * Both ledgers must share one Durable Object storage transaction.
 * This module never authorizes execution, signing, or submission.
 */
class ReservationAbort extends Error {
  constructor(result) {
    super(result?.reason || "Order/budget reservation was rejected");
    this.result = result;
  }
}

export class OrderBudgetCoordinator {
  constructor(storage, { orderLedger, budgetLedger } = {}) {
    if (!storage || typeof storage.transaction !== "function" ||
        !orderLedger || typeof orderLedger.createInTransaction !== "function" ||
        !budgetLedger || typeof budgetLedger.reserveInTransaction !== "function" ||
        orderLedger.storage !== storage || budgetLedger.storage !== storage) {
      throw new TypeError("Order and budget ledgers must share the same transactional storage");
    }
    this.storage = storage;
    this.orderLedger = orderLedger;
    this.budgetLedger = budgetLedger;
  }

  async reserveOrder({ record, requestHash, budget }) {
    if (!record || typeof record !== "object" || !budget ||
        typeof budget !== "object" || record.orderId !== budget.reservationId) {
      return { ok: false, reason: "Order and budget reservation IDs must match" };
    }

    // The reservation is meaningful only when it is bound to the same
    // authenticated wallet and cannot exceed the order's immutable fee cap.
    // The budget ledger separately verifies the HMAC-authenticated,
    // session-bound wallet ownership proof inside this same transaction.
    const binding = record.settlementBinding;
    if (!binding || typeof binding !== "object" || Array.isArray(binding) ||
        typeof binding.owner !== "string" ||
        typeof budget.owner !== "string" || budget.owner !== binding.owner ||
        typeof budget.sessionBinding !== "string" ||
        !/^[a-f0-9]{64}$/.test(budget.sessionBinding) ||
        typeof binding.maxFeeLamports !== "string" ||
        !/^[1-9][0-9]{0,39}$/.test(binding.maxFeeLamports) ||
        typeof budget.feeLamports !== "string" ||
        !/^(0|[1-9][0-9]{0,39})$/.test(budget.feeLamports) ||
        BigInt(budget.feeLamports) > BigInt(binding.maxFeeLamports)) {
      return {
        ok: false,
        reason: "Order settlement wallet, authenticated session, or fee ceiling does not match the budget reservation"
      };
    }
    try {
      return await this.storage.transaction(async txn => {
        const budgetResult = await this.budgetLedger.reserveInTransaction(txn, budget);
        if (!budgetResult?.ok) throw new ReservationAbort(budgetResult);
        const orderResult = await this.orderLedger.createInTransaction(txn, record, requestHash);
        if (!orderResult?.ok) throw new ReservationAbort(orderResult);
        if (!!budgetResult.duplicate !== !!orderResult.duplicate) {
          throw new ReservationAbort({
            ok: false,
            conflict: true,
            reason: "Order and budget reservation idempotency states do not match"
          });
        }
        return {
          ok: true,
          duplicate: !!orderResult.duplicate,
          order: orderResult,
          budget: budgetResult,
          execution: "not-authorized"
        };
      });
    } catch (error) {
      if (error instanceof ReservationAbort) return error.result;
      throw error;
    }
  }
}
