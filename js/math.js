// Safe offline math expression evaluator (no eval / Function).
// Supports +, -, *, /, ^, parentheses, sqrt(), log(), ln(), pow(), abs(), sin(), cos(), tan(), pi, e.

const FUNCTIONS = {
  sqrt: {
    args: [1, 1],
    fn: ([x]) => {
      if (x < 0) throw new Error('Square root of a negative number is not real.');
      return Math.sqrt(x);
    },
  },
  log: {
    args: [1, 2],
    fn: ([x, base]) => {
      if (x <= 0) throw new Error('Logarithm requires a positive number.');
      if (base === undefined) return Math.log10(x);
      if (base <= 0 || base === 1) throw new Error('Logarithm base must be positive and not 1.');
      return Math.log(x) / Math.log(base);
    },
  },
  ln: {
    args: [1, 1],
    fn: ([x]) => {
      if (x <= 0) throw new Error('Natural logarithm requires a positive number.');
      return Math.log(x);
    },
  },
  pow: {
    args: [2, 2],
    fn: ([x, y]) => Math.pow(x, y),
  },
  abs: {
    args: [1, 1],
    fn: ([x]) => Math.abs(x),
  },
  sin: {
    args: [1, 1],
    fn: ([x]) => Math.sin(x),
  },
  cos: {
    args: [1, 1],
    fn: ([x]) => Math.cos(x),
  },
  tan: {
    args: [1, 1],
    fn: ([x]) => {
      if (Math.abs(Math.cos(x)) < 1e-15) throw new Error('Tangent is undefined at this angle.');
      return Math.tan(x);
    },
  },
};

const CONSTANTS = {
  pi: Math.PI,
  e: Math.E,
};

const IDENT_RE = /^[a-z]+$/i;

function tokenizeMath(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(input[i + 1] ?? ''))) {
      const m = input.slice(i).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
      const val = Number(m[0]);
      if (!Number.isFinite(val)) throw new Error(`Invalid number "${m[0]}".`);
      tokens.push({ type: 'num', value: val });
      i += m[0].length;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      const m = input.slice(i).match(/^[a-zA-Z]+/);
      const name = m[0].toLowerCase();
      if (!(name in FUNCTIONS) && !(name in CONSTANTS)) {
        throw new Error(`Unknown function or symbol "${m[0]}".`);
      }
      tokens.push({ type: 'id', value: name });
      i += m[0].length;
      continue;
    }
    if ('+-*/^(),'.includes(ch)) {
      tokens.push({ type: ch, value: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${ch}".`);
  }
  return tokens;
}

function canImplicitMultiply(prev, next) {
  if (!prev || !next) return false;
  const endsValue = prev.type === 'num' || prev.type === ')' || (prev.type === 'id' && prev.value in CONSTANTS);
  const startsValue = next.type === 'num' || next.type === '(' || next.type === 'id';
  return endsValue && startsValue;
}

export function evaluateMath(expr) {
  const tokens = tokenizeMath(expr);
  if (!tokens.length) throw new Error('Enter a math expression to calculate.');

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpr() {
    let val = parseTerm();
    while (peek()?.type === '+' || peek()?.type === '-') {
      const op = consume().type;
      const rhs = parseTerm();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  }

  function parseTerm() {
    let val = parseUnary();
    while (peek()) {
      const t = peek();
      if (t.type === '*' || t.type === '/') {
        consume();
        const rhs = parseUnary();
        if (t.type === '/' && rhs === 0) throw new Error('Division by zero is undefined.');
        val = t.type === '*' ? val * rhs : val / rhs;
      } else if (canImplicitMultiply(tokens[pos - 1], t)) {
        val *= parseUnary();
      } else {
        break;
      }
    }
    return val;
  }

  function parseUnary() {
    if (peek()?.type === '+') {
      consume();
      return parseUnary();
    }
    if (peek()?.type === '-') {
      consume();
      return -parseUnary();
    }
    return parsePower();
  }

  function parsePower() {
    const base = parsePrimary();
    if (peek()?.type === '^') {
      consume();
      const exp = parseUnary();
      return Math.pow(base, exp);
    }
    return base;
  }

  function parsePrimary() {
    const t = peek();
    if (!t) throw new Error('Incomplete expression.');
    if (t.type === 'num') {
      consume();
      return t.value;
    }
    if (t.type === 'id') {
      consume();
      if (peek()?.type === '(') {
        const spec = FUNCTIONS[t.value];
        if (!spec) throw new Error(`"${t.value}" is a constant, not a function.`);
        consume(); // '('
        const args = [];
        if (peek()?.type !== ')') {
          args.push(parseExpr());
          while (peek()?.type === ',') {
            consume();
            args.push(parseExpr());
          }
        }
        if (peek()?.type !== ')') throw new Error(`Mismatched parentheses in ${t.value}().`);
        consume(); // ')'
        const [minArgs, maxArgs] = spec.args;
        if (args.length < minArgs || args.length > maxArgs) {
          const expected = minArgs === maxArgs ? `${minArgs}` : `${minArgs} or ${maxArgs}`;
          throw new Error(`${t.value}() expects ${expected} argument${maxArgs === 1 ? '' : 's'}.`);
        }
        return spec.fn(args);
      }
      if (t.value in CONSTANTS) return CONSTANTS[t.value];
      throw new Error(`Missing parentheses after function "${t.value}".`);
    }
    if (t.type === '(') {
      consume();
      if (peek()?.type === ')') throw new Error('Empty parentheses "()".');
      const val = parseExpr();
      if (peek()?.type !== ')') throw new Error('Mismatched parentheses: missing ")".');
      consume();
      return val;
    }
    throw new Error(`Unexpected "${t.value}" in expression.`);
  }

  const result = parseExpr();
  if (pos < tokens.length) {
    const leftover = peek();
    if (leftover.type === ')') throw new Error('Mismatched parentheses: unexpected ")".');
    throw new Error(`Unexpected "${leftover.value}" in expression.`);
  }
  if (!Number.isFinite(result)) throw new Error('Result is undefined or out of range.');
  return Object.is(result, -0) ? 0 : result;
}

export function formatMathResult(value) {
  if (Object.is(value, -0) || value === 0) return '0';
  const rounded = Number(value.toPrecision(12));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** Detects pure math expressions or `calculate/compute/solve/evaluate <expr>`. Returns null for theory/MCQ text. */
export function tryEvaluateMathInput(raw) {
  const trimmed = raw.trim();
  if (!trimmed || /\n/.test(trimmed)) return null;

  const prefix = trimmed.match(/^(?:calculate|compute|solve|evaluate)\s*(?::\s*|\s+)(.+)$/i);
  const hadPrefix = Boolean(prefix);
  let expr = (prefix ? prefix[1] : trimmed).trim();
  if (hadPrefix) expr = expr.replace(/\?+$/, '').trim();
  expr = expr.replace(/\s*=\s*\??$/, '').trim();
  if (!expr) return null;

  // Reject characters outside arithmetic/functions/constants (e.g., ':', '?', quotes, or MCQ markers).
  if (!/^[\d\s+\-*/^().,a-zA-Z]+$/.test(expr)) return null;

  // Every alphabetic token (except scientific notation like 1e-5) must be a known math symbol.
  const withoutSci = expr.replace(/(?:\d+(?:\.\d*)?|\.\d+)e[+-]?\d+/gi, '0');
  const words = withoutSci.match(/[a-zA-Z]+/g) || [];
  if (words.some((w) => !IDENT_RE.test(w) || (!(w.toLowerCase() in FUNCTIONS) && !(w.toLowerCase() in CONSTANTS)))) {
    return null;
  }

  // Without a leading command, require an operator, function call, or `pi` so plain numbers ("42") stay searchable.
  if (!hadPrefix) {
    const hasOperator = /[+\-*/^]/.test(expr);
    const hasFunc = words.some((w) => w.toLowerCase() in FUNCTIONS);
    const hasPi = words.some((w) => w.toLowerCase() === 'pi');
    if (!hasOperator && !hasFunc && !hasPi) return null;
  }

  try {
    const value = evaluateMath(expr);
    return { ok: true, expr, value, formatted: formatMathResult(value) };
  } catch (err) {
    return { ok: false, expr, error: err.message || 'Invalid math expression.' };
  }
}
