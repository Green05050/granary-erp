import { Link } from 'react-router-dom';
import { Page } from '../lib';

function Posting({ rows }: { rows: [step: string, debit: string, credit: string, why: string][] }) {
  return (
    <div className="sheet" style={{ margin: '12px 0 4px' }}>
      <table className="ledger">
        <thead><tr><th>Step</th><th>Debit</th><th>Credit</th><th>What it means</th></tr></thead>
        <tbody>
          {rows.map(([step, debit, credit, why]) => (
            <tr key={step}><td className="nowrap"><b>{step}</b></td><td>{debit}</td><td>{credit}</td><td className="muted">{why}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Learn() {
  return (
    <Page title="How an ERP works" sub="A short guide to what this system is doing underneath, with exercises to try on the demo company. Some exercises need a role that can make the change; General manager can do them all.">
      <div className="prose">
        <h2 style={{ marginTop: 8 }}>The idea in one paragraph</h2>
        <p>
          ERP stands for enterprise resource planning. The name is grander than the idea. A business has departments that each keep
          records: sales has orders, the warehouse has stock, purchasing has suppliers, finance has accounts. An ERP puts all of those
          records in one database, so that one event is recorded once and every department sees its consequences. When the warehouse
          ships a box, stock goes down, the cost of that box becomes an expense, and the customer can be invoiced, without anyone
          retyping anything.
        </p>
        <p>
          Underneath, almost everything comes down to two ledgers. The <b>stock ledger</b> records every movement of goods. The{' '}
          <b>general ledger</b> records every movement of money or value. Sales, purchasing and production are really just screens that
          add lines to those two ledgers in the right order.
        </p>

        <h2>Order to cash: the sales cycle</h2>
        <p>
          A sale passes through four documents. Notice that the order itself posts nothing. A promise to deliver is not yet a sale, so
          the ledgers stay untouched until goods actually move.
        </p>
      </div>
      <Posting rows={[
        ['Sales order', 'Nothing', 'Nothing', 'A commitment. Stock is promised to the customer but has not moved.'],
        ['Delivery', 'Cost of goods sold', 'Inventory', 'Goods leave. Their cost stops being an asset and becomes an expense.'],
        ['Invoice', 'Accounts receivable', 'Sales, and tax on sales', 'The sale is recognised as income and the customer now owes you.'],
        ['Payment', 'Bank', 'Accounts receivable', 'The customer pays. One asset (a debt) turns into another (cash).'],
      ]} />
      <div className="prose">
        <p>Profit on the sale is the invoice amount less the delivery cost. It appears in the ledger as soon as both are posted, whether or not the customer has paid.</p>

        <h2>Procure to pay: the purchasing cycle</h2>
        <p>
          Buying mirrors selling. The check that matters is the <b>three-way match</b>: the purchase order says what you asked for, the
          receipt says what arrived, and the bill says what the supplier is charging. This system only lets a bill cover goods that
          have been received, which is how businesses avoid paying for things that never turned up.
        </p>
      </div>
      <Posting rows={[
        ['Purchase order', 'Nothing', 'Nothing', 'A commitment to buy.'],
        ['Receipt', 'Inventory', 'Goods received not invoiced', 'Stock arrives. You owe for it, but the bill has not come yet.'],
        ['Supplier bill', 'Goods received not invoiced, and tax on purchases', 'Accounts payable', 'The bill replaces the temporary debt with a real one to a named supplier.'],
        ['Payment', 'Accounts payable', 'Bank', 'You pay. The debt and the cash both go down.'],
      ]} />

      <div className="prose">
        <h2>Putting things right: credit notes and returns</h2>
        <p>
          Once an invoice is posted it is never edited or deleted, because the customer has a copy and the ledger has moved. Mistakes
          and returns are handled by a second document that reverses the first: a <b>credit note</b>. The same idea applies to a
          supplier's bill. If the goods come back, stock moves too.
        </p>
      </div>
      <Posting rows={[
        ['Credit note', 'Sales, and tax on sales', 'Accounts receivable', 'Part of the sale is cancelled, so the customer owes less.'],
        ['Goods returned', 'Inventory', 'Cost of goods sold', 'The goods are back on the shelf at what they cost, so that cost is no longer an expense.'],
        ['Refund', 'Accounts receivable', 'Bank', 'Only needed if the invoice was already paid: the customer gets money back.'],
        ['Supplier credit', 'Accounts payable', 'Inventory, and tax on purchases', 'You sent goods back, so you hold less stock and owe the supplier less.'],
      ]} />
      <div className="prose">
        <p>If the invoice is still unpaid, the credit simply reduces what is owed and no money moves. If it was already paid, the credit becomes a refund due.</p>

        <h2>Who may do what: roles</h2>
        <p>
          Every signed-in user can read everything, but a role decides what they can change. Sales takes the order, the warehouse ships
          it, and accounts invoices it and records the payment. Splitting one transaction across people is called{' '}
          <b>segregation of duties</b>. It means no single person can invent a sale, ship the goods to themselves and hide the debt, and
          it means every document is seen by a second pair of eyes. The <b>activity log</b> records who did each step.
        </p>

        <h2>Make to stock: production</h2>
        <p>
          A <b>bill of materials</b> is a recipe: what goes into one unit of a product. A <b>work order</b> is an instruction to follow
          the recipe a number of times. Completing it removes the components from stock and adds the finished product, valued at exactly
          what the components cost. No profit appears at this point. Value has changed shape, from teas and boxes into a hamper, and
          profit only appears when the hamper is sold.
        </p>

        <h2>What stock costs: moving average</h2>
        <p>
          If you buy ten jars at £4.00 and later ten more at £6.00, what did the jar you just sold cost? This system uses the moving
          average: the twenty jars are worth £100 together, so each costs £5.00. Every receipt recalculates the average, and every
          delivery leaves at the average on that day. Other methods exist, such as first in first out, and choosing one is an
          accounting policy decision.
        </p>

        <h2>When to reorder: forecasting</h2>
        <p>
          A reorder point answers one question: how low can stock go before a new order must be placed? It has two parts. The first is
          the demand you expect while waiting for the delivery: forecast demand a week, times the lead time in weeks. The second is{' '}
          <b>safety stock</b>, a cushion for weeks that sell better than forecast. A product with steady demand needs little cushion;
          an erratic one needs more. The <b>service level</b> in Settings sets how cautious to be: at 95%, stock should last through
          95 order cycles in 100.
        </p>
        <p>
          The forecast here is exponential smoothing: an average of past weeks in which recent weeks count for more. It is simple, but
          it is the starting point for most demand planning, and you can see each product's history and forecast on{' '}
          <Link to="/inventory/reorder">Reorder and forecast</Link>.
        </p>

        <h2>Why the books always balance</h2>
        <p>
          Every journal entry has two sides of equal size. A debit is the left side and a credit is the right side. Neither word means
          good or bad. Assets and expenses grow with debits; liabilities, equity and income grow with credits. Because each entry
          balances, the whole ledger balances, which gives the accounting equation: assets equal liabilities plus equity. The balance
          sheet in <Link to="/finance/reports">Reports</Link> checks this for you.
        </p>

        <h2>Exercises on the demo company</h2>
        <p>Work through these in order. After each step, open the order and read the "What this posted" section at the bottom.</p>
        <ol>
          <li>
            <b>Sell something.</b> Go to <Link to="/sales/orders/new">New sales order</Link>, pick a customer, add two products and save
            and confirm. Look at the product's available quantity before and after. What changed, and what did not?
          </li>
          <li>
            <b>Deliver it.</b> On the order, choose Deliver goods. Then find the entry in the <Link to="/finance/journal">Journal</Link>.
            Which two accounts moved, and why is the amount lower than the order total?
          </li>
          <li>
            <b>Invoice it and take payment.</b> Create the invoice, then record the payment. Watch Accounts receivable go up and then
            back to nil in the T-accounts.
          </li>
          <li>
            <b>Run out of stock on purpose.</b> Write a sales order for more of a product than you have. Try to deliver it. Deliver part
            of it instead, and see how the order stays open for the rest.
          </li>
          <li>
            <b>Replenish.</b> Open <Link to="/inventory/reorder">Reorder</Link> and create the suggested orders. Confirm a purchase order,
            receive it, and try to record the bill before and after receiving.
          </li>
          <li>
            <b>Take a return.</b> Open a paid customer invoice, choose Credit or return, and credit one unit with the goods coming back.
            Watch stock rise, Cost of goods sold fall, and a refund become due. Then try it again on an unpaid invoice. What is different?
          </li>
          <li>
            <b>Hit a wall on purpose.</b> Sign out and come back as Sales. Create and confirm an order, then try to deliver or invoice
            it. Switch to Warehouse, then Accounts, to finish it. As the owner, read the activity log afterwards.
          </li>
          <li>
            <b>Set reorder points from demand.</b> Open Reorder and forecast, compare a steady seller with an erratic one, and see how
            the safety stock differs. Change the service level in Settings and look again.
          </li>
          <li>
            <b>Make a hamper.</b> Open <Link to="/production/work-orders">Work orders</Link>, complete the planned one, and compare the
            cost per unit with the bill of materials. Then look at the stock card of one of its components.
          </li>
          <li>
            <b>Pay the rent.</b> Post a manual journal entry: debit Rent, credit Bank. Then open the profit and loss report and find it.
          </li>
          <li>
            <b>Check the books.</b> In Reports, compare the Inventory accounts on the balance sheet with the stock value on the Products
            page. They should match to the penny. Why must they?
          </li>
        </ol>

        <h2>Words you will meet</h2>
        <dl>
          <dt>Master data</dt><dd>The lists that documents refer to: customers, suppliers, products, accounts. Set up once, used everywhere.</dd>
          <dt>Document</dt><dd>A record of something happening: an order, a delivery, an invoice, a payment.</dd>
          <dt>Posting</dt><dd>Writing a document's effect into a ledger. Once posted, entries are never edited, only reversed by new ones.</dd>
          <dt>Accounts receivable</dt><dd>Money customers owe you for invoices not yet paid.</dd>
          <dt>Accounts payable</dt><dd>Money you owe suppliers for bills not yet paid.</dd>
          <dt>Cost of goods sold</dt><dd>What the goods you sold cost you. Sales less this is gross profit.</dd>
          <dt>Goods received not invoiced</dt><dd>A holding account for stock that has arrived before its bill. It should return to nil once every receipt is billed.</dd>
          <dt>Reorder point</dt><dd>The stock level at which you should buy or make more.</dd>
          <dt>Payment terms</dt><dd>How long a customer has to pay, which sets the invoice due date.</dd>
          <dt>Credit note</dt><dd>A document that reverses part or all of an invoice. The invoice itself is never changed.</dd>
          <dt>Segregation of duties</dt><dd>Splitting a transaction between people so that no one can both do something and hide it.</dd>
          <dt>Audit trail</dt><dd>A permanent record of who changed what and when.</dd>
          <dt>Lead time</dt><dd>How long a supplier takes from order to delivery.</dd>
          <dt>Safety stock</dt><dd>Extra stock held to cover demand that turns out higher than forecast.</dd>
          <dt>Trial balance</dt><dd>A list of every account's balance. Total debits must equal total credits.</dd>
        </dl>
      </div>
    </Page>
  );
}
