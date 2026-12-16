import { createRequire as __WEBPACK_EXTERNAL_createRequire } from "module";
/******/ var __webpack_modules__ = ({

/***/ 181:
/***/ ((module) => {

module.exports = __WEBPACK_EXTERNAL_createRequire(import.meta.url)("buffer");

/***/ }),

/***/ 932:
/***/ ((module) => {

module.exports = __WEBPACK_EXTERNAL_createRequire(import.meta.url)("process");

/***/ }),

/***/ 8469:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var Scalar = __nccwpck_require__(7653);
var YAMLMap = __nccwpck_require__(246);
var YAMLSeq = __nccwpck_require__(6367);
var resolveBlockMap = __nccwpck_require__(8223);
var resolveBlockSeq = __nccwpck_require__(6606);
var resolveFlowCollection = __nccwpck_require__(70);

function resolveCollection(CN, ctx, token, onError, tagName, tag) {
    const coll = token.type === 'block-map'
        ? resolveBlockMap.resolveBlockMap(CN, ctx, token, onError, tag)
        : token.type === 'block-seq'
            ? resolveBlockSeq.resolveBlockSeq(CN, ctx, token, onError, tag)
            : resolveFlowCollection.resolveFlowCollection(CN, ctx, token, onError, tag);
    const Coll = coll.constructor;
    // If we got a tagName matching the class, or the tag name is '!',
    // then use the tagName from the node class used to create it.
    if (tagName === '!' || tagName === Coll.tagName) {
        coll.tag = Coll.tagName;
        return coll;
    }
    if (tagName)
        coll.tag = tagName;
    return coll;
}
function composeCollection(CN, ctx, token, props, onError) {
    const tagToken = props.tag;
    const tagName = !tagToken
        ? null
        : ctx.directives.tagName(tagToken.source, msg => onError(tagToken, 'TAG_RESOLVE_FAILED', msg));
    if (token.type === 'block-seq') {
        const { anchor, newlineAfterProp: nl } = props;
        const lastProp = anchor && tagToken
            ? anchor.offset > tagToken.offset
                ? anchor
                : tagToken
            : (anchor ?? tagToken);
        if (lastProp && (!nl || nl.offset < lastProp.offset)) {
            const message = 'Missing newline after block sequence props';
            onError(lastProp, 'MISSING_CHAR', message);
        }
    }
    const expType = token.type === 'block-map'
        ? 'map'
        : token.type === 'block-seq'
            ? 'seq'
            : token.start.source === '{'
                ? 'map'
                : 'seq';
    // shortcut: check if it's a generic YAMLMap or YAMLSeq
    // before jumping into the custom tag logic.
    if (!tagToken ||
        !tagName ||
        tagName === '!' ||
        (tagName === YAMLMap.YAMLMap.tagName && expType === 'map') ||
        (tagName === YAMLSeq.YAMLSeq.tagName && expType === 'seq')) {
        return resolveCollection(CN, ctx, token, onError, tagName);
    }
    let tag = ctx.schema.tags.find(t => t.tag === tagName && t.collection === expType);
    if (!tag) {
        const kt = ctx.schema.knownTags[tagName];
        if (kt?.collection === expType) {
            ctx.schema.tags.push(Object.assign({}, kt, { default: false }));
            tag = kt;
        }
        else {
            if (kt) {
                onError(tagToken, 'BAD_COLLECTION_TYPE', `${kt.tag} used for ${expType} collection, but expects ${kt.collection ?? 'scalar'}`, true);
            }
            else {
                onError(tagToken, 'TAG_RESOLVE_FAILED', `Unresolved tag: ${tagName}`, true);
            }
            return resolveCollection(CN, ctx, token, onError, tagName);
        }
    }
    const coll = resolveCollection(CN, ctx, token, onError, tagName, tag);
    const res = tag.resolve?.(coll, msg => onError(tagToken, 'TAG_RESOLVE_FAILED', msg), ctx.options) ?? coll;
    const node = identity.isNode(res)
        ? res
        : new Scalar.Scalar(res);
    node.range = coll.range;
    node.tag = tagName;
    if (tag?.format)
        node.format = tag.format;
    return node;
}

exports.composeCollection = composeCollection;


/***/ }),

/***/ 6883:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Document = __nccwpck_require__(2893);
var composeNode = __nccwpck_require__(1070);
var resolveEnd = __nccwpck_require__(76);
var resolveProps = __nccwpck_require__(5479);

function composeDoc(options, directives, { offset, start, value, end }, onError) {
    const opts = Object.assign({ _directives: directives }, options);
    const doc = new Document.Document(undefined, opts);
    const ctx = {
        atKey: false,
        atRoot: true,
        directives: doc.directives,
        options: doc.options,
        schema: doc.schema
    };
    const props = resolveProps.resolveProps(start, {
        indicator: 'doc-start',
        next: value ?? end?.[0],
        offset,
        onError,
        parentIndent: 0,
        startOnNewline: true
    });
    if (props.found) {
        doc.directives.docStart = true;
        if (value &&
            (value.type === 'block-map' || value.type === 'block-seq') &&
            !props.hasNewline)
            onError(props.end, 'MISSING_CHAR', 'Block collection cannot start on same line with directives-end marker');
    }
    // @ts-expect-error If Contents is set, let's trust the user
    doc.contents = value
        ? composeNode.composeNode(ctx, value, props, onError)
        : composeNode.composeEmptyNode(ctx, props.end, start, null, props, onError);
    const contentEnd = doc.contents.range[2];
    const re = resolveEnd.resolveEnd(end, contentEnd, false, onError);
    if (re.comment)
        doc.comment = re.comment;
    doc.range = [offset, contentEnd, re.offset];
    return doc;
}

exports.composeDoc = composeDoc;


/***/ }),

/***/ 1070:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Alias = __nccwpck_require__(5329);
var identity = __nccwpck_require__(695);
var composeCollection = __nccwpck_require__(8469);
var composeScalar = __nccwpck_require__(3397);
var resolveEnd = __nccwpck_require__(76);
var utilEmptyScalarPosition = __nccwpck_require__(7751);

const CN = { composeNode, composeEmptyNode };
function composeNode(ctx, token, props, onError) {
    const atKey = ctx.atKey;
    const { spaceBefore, comment, anchor, tag } = props;
    let node;
    let isSrcToken = true;
    switch (token.type) {
        case 'alias':
            node = composeAlias(ctx, token, onError);
            if (anchor || tag)
                onError(token, 'ALIAS_PROPS', 'An alias node must not specify any properties');
            break;
        case 'scalar':
        case 'single-quoted-scalar':
        case 'double-quoted-scalar':
        case 'block-scalar':
            node = composeScalar.composeScalar(ctx, token, tag, onError);
            if (anchor)
                node.anchor = anchor.source.substring(1);
            break;
        case 'block-map':
        case 'block-seq':
        case 'flow-collection':
            node = composeCollection.composeCollection(CN, ctx, token, props, onError);
            if (anchor)
                node.anchor = anchor.source.substring(1);
            break;
        default: {
            const message = token.type === 'error'
                ? token.message
                : `Unsupported token (type: ${token.type})`;
            onError(token, 'UNEXPECTED_TOKEN', message);
            node = composeEmptyNode(ctx, token.offset, undefined, null, props, onError);
            isSrcToken = false;
        }
    }
    if (anchor && node.anchor === '')
        onError(anchor, 'BAD_ALIAS', 'Anchor cannot be an empty string');
    if (atKey &&
        ctx.options.stringKeys &&
        (!identity.isScalar(node) ||
            typeof node.value !== 'string' ||
            (node.tag && node.tag !== 'tag:yaml.org,2002:str'))) {
        const msg = 'With stringKeys, all keys must be strings';
        onError(tag ?? token, 'NON_STRING_KEY', msg);
    }
    if (spaceBefore)
        node.spaceBefore = true;
    if (comment) {
        if (token.type === 'scalar' && token.source === '')
            node.comment = comment;
        else
            node.commentBefore = comment;
    }
    // @ts-expect-error Type checking misses meaning of isSrcToken
    if (ctx.options.keepSourceTokens && isSrcToken)
        node.srcToken = token;
    return node;
}
function composeEmptyNode(ctx, offset, before, pos, { spaceBefore, comment, anchor, tag, end }, onError) {
    const token = {
        type: 'scalar',
        offset: utilEmptyScalarPosition.emptyScalarPosition(offset, before, pos),
        indent: -1,
        source: ''
    };
    const node = composeScalar.composeScalar(ctx, token, tag, onError);
    if (anchor) {
        node.anchor = anchor.source.substring(1);
        if (node.anchor === '')
            onError(anchor, 'BAD_ALIAS', 'Anchor cannot be an empty string');
    }
    if (spaceBefore)
        node.spaceBefore = true;
    if (comment) {
        node.comment = comment;
        node.range[2] = end;
    }
    return node;
}
function composeAlias({ options }, { offset, source, end }, onError) {
    const alias = new Alias.Alias(source.substring(1));
    if (alias.source === '')
        onError(offset, 'BAD_ALIAS', 'Alias cannot be an empty string');
    if (alias.source.endsWith(':'))
        onError(offset + source.length - 1, 'BAD_ALIAS', 'Alias ending in : is ambiguous', true);
    const valueEnd = offset + source.length;
    const re = resolveEnd.resolveEnd(end, valueEnd, options.strict, onError);
    alias.range = [offset, valueEnd, re.offset];
    if (re.comment)
        alias.comment = re.comment;
    return alias;
}

exports.composeEmptyNode = composeEmptyNode;
exports.composeNode = composeNode;


/***/ }),

/***/ 3397:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var Scalar = __nccwpck_require__(7653);
var resolveBlockScalar = __nccwpck_require__(7057);
var resolveFlowScalar = __nccwpck_require__(1834);

function composeScalar(ctx, token, tagToken, onError) {
    const { value, type, comment, range } = token.type === 'block-scalar'
        ? resolveBlockScalar.resolveBlockScalar(ctx, token, onError)
        : resolveFlowScalar.resolveFlowScalar(token, ctx.options.strict, onError);
    const tagName = tagToken
        ? ctx.directives.tagName(tagToken.source, msg => onError(tagToken, 'TAG_RESOLVE_FAILED', msg))
        : null;
    let tag;
    if (ctx.options.stringKeys && ctx.atKey) {
        tag = ctx.schema[identity.SCALAR];
    }
    else if (tagName)
        tag = findScalarTagByName(ctx.schema, value, tagName, tagToken, onError);
    else if (token.type === 'scalar')
        tag = findScalarTagByTest(ctx, value, token, onError);
    else
        tag = ctx.schema[identity.SCALAR];
    let scalar;
    try {
        const res = tag.resolve(value, msg => onError(tagToken ?? token, 'TAG_RESOLVE_FAILED', msg), ctx.options);
        scalar = identity.isScalar(res) ? res : new Scalar.Scalar(res);
    }
    catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        onError(tagToken ?? token, 'TAG_RESOLVE_FAILED', msg);
        scalar = new Scalar.Scalar(value);
    }
    scalar.range = range;
    scalar.source = value;
    if (type)
        scalar.type = type;
    if (tagName)
        scalar.tag = tagName;
    if (tag.format)
        scalar.format = tag.format;
    if (comment)
        scalar.comment = comment;
    return scalar;
}
function findScalarTagByName(schema, value, tagName, tagToken, onError) {
    if (tagName === '!')
        return schema[identity.SCALAR]; // non-specific tag
    const matchWithTest = [];
    for (const tag of schema.tags) {
        if (!tag.collection && tag.tag === tagName) {
            if (tag.default && tag.test)
                matchWithTest.push(tag);
            else
                return tag;
        }
    }
    for (const tag of matchWithTest)
        if (tag.test?.test(value))
            return tag;
    const kt = schema.knownTags[tagName];
    if (kt && !kt.collection) {
        // Ensure that the known tag is available for stringifying,
        // but does not get used by default.
        schema.tags.push(Object.assign({}, kt, { default: false, test: undefined }));
        return kt;
    }
    onError(tagToken, 'TAG_RESOLVE_FAILED', `Unresolved tag: ${tagName}`, tagName !== 'tag:yaml.org,2002:str');
    return schema[identity.SCALAR];
}
function findScalarTagByTest({ atKey, directives, schema }, value, token, onError) {
    const tag = schema.tags.find(tag => (tag.default === true || (atKey && tag.default === 'key')) &&
        tag.test?.test(value)) || schema[identity.SCALAR];
    if (schema.compat) {
        const compat = schema.compat.find(tag => tag.default && tag.test?.test(value)) ??
            schema[identity.SCALAR];
        if (tag.tag !== compat.tag) {
            const ts = directives.tagString(tag.tag);
            const cs = directives.tagString(compat.tag);
            const msg = `Value may be parsed as either ${ts} or ${cs}`;
            onError(token, 'TAG_RESOLVE_FAILED', msg, true);
        }
    }
    return tag;
}

exports.composeScalar = composeScalar;


/***/ }),

/***/ 1520:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var node_process = __nccwpck_require__(932);
var directives = __nccwpck_require__(7566);
var Document = __nccwpck_require__(2893);
var errors = __nccwpck_require__(7816);
var identity = __nccwpck_require__(695);
var composeDoc = __nccwpck_require__(6883);
var resolveEnd = __nccwpck_require__(76);

function getErrorPos(src) {
    if (typeof src === 'number')
        return [src, src + 1];
    if (Array.isArray(src))
        return src.length === 2 ? src : [src[0], src[1]];
    const { offset, source } = src;
    return [offset, offset + (typeof source === 'string' ? source.length : 1)];
}
function parsePrelude(prelude) {
    let comment = '';
    let atComment = false;
    let afterEmptyLine = false;
    for (let i = 0; i < prelude.length; ++i) {
        const source = prelude[i];
        switch (source[0]) {
            case '#':
                comment +=
                    (comment === '' ? '' : afterEmptyLine ? '\n\n' : '\n') +
                        (source.substring(1) || ' ');
                atComment = true;
                afterEmptyLine = false;
                break;
            case '%':
                if (prelude[i + 1]?.[0] !== '#')
                    i += 1;
                atComment = false;
                break;
            default:
                // This may be wrong after doc-end, but in that case it doesn't matter
                if (!atComment)
                    afterEmptyLine = true;
                atComment = false;
        }
    }
    return { comment, afterEmptyLine };
}
/**
 * Compose a stream of CST nodes into a stream of YAML Documents.
 *
 * ```ts
 * import { Composer, Parser } from 'yaml'
 *
 * const src: string = ...
 * const tokens = new Parser().parse(src)
 * const docs = new Composer().compose(tokens)
 * ```
 */
class Composer {
    constructor(options = {}) {
        this.doc = null;
        this.atDirectives = false;
        this.prelude = [];
        this.errors = [];
        this.warnings = [];
        this.onError = (source, code, message, warning) => {
            const pos = getErrorPos(source);
            if (warning)
                this.warnings.push(new errors.YAMLWarning(pos, code, message));
            else
                this.errors.push(new errors.YAMLParseError(pos, code, message));
        };
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        this.directives = new directives.Directives({ version: options.version || '1.2' });
        this.options = options;
    }
    decorate(doc, afterDoc) {
        const { comment, afterEmptyLine } = parsePrelude(this.prelude);
        //console.log({ dc: doc.comment, prelude, comment })
        if (comment) {
            const dc = doc.contents;
            if (afterDoc) {
                doc.comment = doc.comment ? `${doc.comment}\n${comment}` : comment;
            }
            else if (afterEmptyLine || doc.directives.docStart || !dc) {
                doc.commentBefore = comment;
            }
            else if (identity.isCollection(dc) && !dc.flow && dc.items.length > 0) {
                let it = dc.items[0];
                if (identity.isPair(it))
                    it = it.key;
                const cb = it.commentBefore;
                it.commentBefore = cb ? `${comment}\n${cb}` : comment;
            }
            else {
                const cb = dc.commentBefore;
                dc.commentBefore = cb ? `${comment}\n${cb}` : comment;
            }
        }
        if (afterDoc) {
            Array.prototype.push.apply(doc.errors, this.errors);
            Array.prototype.push.apply(doc.warnings, this.warnings);
        }
        else {
            doc.errors = this.errors;
            doc.warnings = this.warnings;
        }
        this.prelude = [];
        this.errors = [];
        this.warnings = [];
    }
    /**
     * Current stream status information.
     *
     * Mostly useful at the end of input for an empty stream.
     */
    streamInfo() {
        return {
            comment: parsePrelude(this.prelude).comment,
            directives: this.directives,
            errors: this.errors,
            warnings: this.warnings
        };
    }
    /**
     * Compose tokens into documents.
     *
     * @param forceDoc - If the stream contains no document, still emit a final document including any comments and directives that would be applied to a subsequent document.
     * @param endOffset - Should be set if `forceDoc` is also set, to set the document range end and to indicate errors correctly.
     */
    *compose(tokens, forceDoc = false, endOffset = -1) {
        for (const token of tokens)
            yield* this.next(token);
        yield* this.end(forceDoc, endOffset);
    }
    /** Advance the composer by one CST token. */
    *next(token) {
        if (node_process.env.LOG_STREAM)
            console.dir(token, { depth: null });
        switch (token.type) {
            case 'directive':
                this.directives.add(token.source, (offset, message, warning) => {
                    const pos = getErrorPos(token);
                    pos[0] += offset;
                    this.onError(pos, 'BAD_DIRECTIVE', message, warning);
                });
                this.prelude.push(token.source);
                this.atDirectives = true;
                break;
            case 'document': {
                const doc = composeDoc.composeDoc(this.options, this.directives, token, this.onError);
                if (this.atDirectives && !doc.directives.docStart)
                    this.onError(token, 'MISSING_CHAR', 'Missing directives-end/doc-start indicator line');
                this.decorate(doc, false);
                if (this.doc)
                    yield this.doc;
                this.doc = doc;
                this.atDirectives = false;
                break;
            }
            case 'byte-order-mark':
            case 'space':
                break;
            case 'comment':
            case 'newline':
                this.prelude.push(token.source);
                break;
            case 'error': {
                const msg = token.source
                    ? `${token.message}: ${JSON.stringify(token.source)}`
                    : token.message;
                const error = new errors.YAMLParseError(getErrorPos(token), 'UNEXPECTED_TOKEN', msg);
                if (this.atDirectives || !this.doc)
                    this.errors.push(error);
                else
                    this.doc.errors.push(error);
                break;
            }
            case 'doc-end': {
                if (!this.doc) {
                    const msg = 'Unexpected doc-end without preceding document';
                    this.errors.push(new errors.YAMLParseError(getErrorPos(token), 'UNEXPECTED_TOKEN', msg));
                    break;
                }
                this.doc.directives.docEnd = true;
                const end = resolveEnd.resolveEnd(token.end, token.offset + token.source.length, this.doc.options.strict, this.onError);
                this.decorate(this.doc, true);
                if (end.comment) {
                    const dc = this.doc.comment;
                    this.doc.comment = dc ? `${dc}\n${end.comment}` : end.comment;
                }
                this.doc.range[2] = end.offset;
                break;
            }
            default:
                this.errors.push(new errors.YAMLParseError(getErrorPos(token), 'UNEXPECTED_TOKEN', `Unsupported token ${token.type}`));
        }
    }
    /**
     * Call at end of input to yield any remaining document.
     *
     * @param forceDoc - If the stream contains no document, still emit a final document including any comments and directives that would be applied to a subsequent document.
     * @param endOffset - Should be set if `forceDoc` is also set, to set the document range end and to indicate errors correctly.
     */
    *end(forceDoc = false, endOffset = -1) {
        if (this.doc) {
            this.decorate(this.doc, true);
            yield this.doc;
            this.doc = null;
        }
        else if (forceDoc) {
            const opts = Object.assign({ _directives: this.directives }, this.options);
            const doc = new Document.Document(undefined, opts);
            if (this.atDirectives)
                this.onError(endOffset, 'MISSING_CHAR', 'Missing directives-end indicator line');
            doc.range = [0, endOffset, endOffset];
            this.decorate(doc, false);
            yield doc;
        }
    }
}

exports.Composer = Composer;


/***/ }),

/***/ 8223:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Pair = __nccwpck_require__(5325);
var YAMLMap = __nccwpck_require__(246);
var resolveProps = __nccwpck_require__(5479);
var utilContainsNewline = __nccwpck_require__(4699);
var utilFlowIndentCheck = __nccwpck_require__(1267);
var utilMapIncludes = __nccwpck_require__(4115);

const startColMsg = 'All mapping items must start at the same column';
function resolveBlockMap({ composeNode, composeEmptyNode }, ctx, bm, onError, tag) {
    const NodeClass = tag?.nodeClass ?? YAMLMap.YAMLMap;
    const map = new NodeClass(ctx.schema);
    if (ctx.atRoot)
        ctx.atRoot = false;
    let offset = bm.offset;
    let commentEnd = null;
    for (const collItem of bm.items) {
        const { start, key, sep, value } = collItem;
        // key properties
        const keyProps = resolveProps.resolveProps(start, {
            indicator: 'explicit-key-ind',
            next: key ?? sep?.[0],
            offset,
            onError,
            parentIndent: bm.indent,
            startOnNewline: true
        });
        const implicitKey = !keyProps.found;
        if (implicitKey) {
            if (key) {
                if (key.type === 'block-seq')
                    onError(offset, 'BLOCK_AS_IMPLICIT_KEY', 'A block sequence may not be used as an implicit map key');
                else if ('indent' in key && key.indent !== bm.indent)
                    onError(offset, 'BAD_INDENT', startColMsg);
            }
            if (!keyProps.anchor && !keyProps.tag && !sep) {
                commentEnd = keyProps.end;
                if (keyProps.comment) {
                    if (map.comment)
                        map.comment += '\n' + keyProps.comment;
                    else
                        map.comment = keyProps.comment;
                }
                continue;
            }
            if (keyProps.newlineAfterProp || utilContainsNewline.containsNewline(key)) {
                onError(key ?? start[start.length - 1], 'MULTILINE_IMPLICIT_KEY', 'Implicit keys need to be on a single line');
            }
        }
        else if (keyProps.found?.indent !== bm.indent) {
            onError(offset, 'BAD_INDENT', startColMsg);
        }
        // key value
        ctx.atKey = true;
        const keyStart = keyProps.end;
        const keyNode = key
            ? composeNode(ctx, key, keyProps, onError)
            : composeEmptyNode(ctx, keyStart, start, null, keyProps, onError);
        if (ctx.schema.compat)
            utilFlowIndentCheck.flowIndentCheck(bm.indent, key, onError);
        ctx.atKey = false;
        if (utilMapIncludes.mapIncludes(ctx, map.items, keyNode))
            onError(keyStart, 'DUPLICATE_KEY', 'Map keys must be unique');
        // value properties
        const valueProps = resolveProps.resolveProps(sep ?? [], {
            indicator: 'map-value-ind',
            next: value,
            offset: keyNode.range[2],
            onError,
            parentIndent: bm.indent,
            startOnNewline: !key || key.type === 'block-scalar'
        });
        offset = valueProps.end;
        if (valueProps.found) {
            if (implicitKey) {
                if (value?.type === 'block-map' && !valueProps.hasNewline)
                    onError(offset, 'BLOCK_AS_IMPLICIT_KEY', 'Nested mappings are not allowed in compact mappings');
                if (ctx.options.strict &&
                    keyProps.start < valueProps.found.offset - 1024)
                    onError(keyNode.range, 'KEY_OVER_1024_CHARS', 'The : indicator must be at most 1024 chars after the start of an implicit block mapping key');
            }
            // value value
            const valueNode = value
                ? composeNode(ctx, value, valueProps, onError)
                : composeEmptyNode(ctx, offset, sep, null, valueProps, onError);
            if (ctx.schema.compat)
                utilFlowIndentCheck.flowIndentCheck(bm.indent, value, onError);
            offset = valueNode.range[2];
            const pair = new Pair.Pair(keyNode, valueNode);
            if (ctx.options.keepSourceTokens)
                pair.srcToken = collItem;
            map.items.push(pair);
        }
        else {
            // key with no value
            if (implicitKey)
                onError(keyNode.range, 'MISSING_CHAR', 'Implicit map keys need to be followed by map values');
            if (valueProps.comment) {
                if (keyNode.comment)
                    keyNode.comment += '\n' + valueProps.comment;
                else
                    keyNode.comment = valueProps.comment;
            }
            const pair = new Pair.Pair(keyNode);
            if (ctx.options.keepSourceTokens)
                pair.srcToken = collItem;
            map.items.push(pair);
        }
    }
    if (commentEnd && commentEnd < offset)
        onError(commentEnd, 'IMPOSSIBLE', 'Map comment with trailing content');
    map.range = [bm.offset, offset, commentEnd ?? offset];
    return map;
}

exports.resolveBlockMap = resolveBlockMap;


/***/ }),

/***/ 7057:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);

function resolveBlockScalar(ctx, scalar, onError) {
    const start = scalar.offset;
    const header = parseBlockScalarHeader(scalar, ctx.options.strict, onError);
    if (!header)
        return { value: '', type: null, comment: '', range: [start, start, start] };
    const type = header.mode === '>' ? Scalar.Scalar.BLOCK_FOLDED : Scalar.Scalar.BLOCK_LITERAL;
    const lines = scalar.source ? splitLines(scalar.source) : [];
    // determine the end of content & start of chomping
    let chompStart = lines.length;
    for (let i = lines.length - 1; i >= 0; --i) {
        const content = lines[i][1];
        if (content === '' || content === '\r')
            chompStart = i;
        else
            break;
    }
    // shortcut for empty contents
    if (chompStart === 0) {
        const value = header.chomp === '+' && lines.length > 0
            ? '\n'.repeat(Math.max(1, lines.length - 1))
            : '';
        let end = start + header.length;
        if (scalar.source)
            end += scalar.source.length;
        return { value, type, comment: header.comment, range: [start, end, end] };
    }
    // find the indentation level to trim from start
    let trimIndent = scalar.indent + header.indent;
    let offset = scalar.offset + header.length;
    let contentStart = 0;
    for (let i = 0; i < chompStart; ++i) {
        const [indent, content] = lines[i];
        if (content === '' || content === '\r') {
            if (header.indent === 0 && indent.length > trimIndent)
                trimIndent = indent.length;
        }
        else {
            if (indent.length < trimIndent) {
                const message = 'Block scalars with more-indented leading empty lines must use an explicit indentation indicator';
                onError(offset + indent.length, 'MISSING_CHAR', message);
            }
            if (header.indent === 0)
                trimIndent = indent.length;
            contentStart = i;
            if (trimIndent === 0 && !ctx.atRoot) {
                const message = 'Block scalar values in collections must be indented';
                onError(offset, 'BAD_INDENT', message);
            }
            break;
        }
        offset += indent.length + content.length + 1;
    }
    // include trailing more-indented empty lines in content
    for (let i = lines.length - 1; i >= chompStart; --i) {
        if (lines[i][0].length > trimIndent)
            chompStart = i + 1;
    }
    let value = '';
    let sep = '';
    let prevMoreIndented = false;
    // leading whitespace is kept intact
    for (let i = 0; i < contentStart; ++i)
        value += lines[i][0].slice(trimIndent) + '\n';
    for (let i = contentStart; i < chompStart; ++i) {
        let [indent, content] = lines[i];
        offset += indent.length + content.length + 1;
        const crlf = content[content.length - 1] === '\r';
        if (crlf)
            content = content.slice(0, -1);
        /* istanbul ignore if already caught in lexer */
        if (content && indent.length < trimIndent) {
            const src = header.indent
                ? 'explicit indentation indicator'
                : 'first line';
            const message = `Block scalar lines must not be less indented than their ${src}`;
            onError(offset - content.length - (crlf ? 2 : 1), 'BAD_INDENT', message);
            indent = '';
        }
        if (type === Scalar.Scalar.BLOCK_LITERAL) {
            value += sep + indent.slice(trimIndent) + content;
            sep = '\n';
        }
        else if (indent.length > trimIndent || content[0] === '\t') {
            // more-indented content within a folded block
            if (sep === ' ')
                sep = '\n';
            else if (!prevMoreIndented && sep === '\n')
                sep = '\n\n';
            value += sep + indent.slice(trimIndent) + content;
            sep = '\n';
            prevMoreIndented = true;
        }
        else if (content === '') {
            // empty line
            if (sep === '\n')
                value += '\n';
            else
                sep = '\n';
        }
        else {
            value += sep + content;
            sep = ' ';
            prevMoreIndented = false;
        }
    }
    switch (header.chomp) {
        case '-':
            break;
        case '+':
            for (let i = chompStart; i < lines.length; ++i)
                value += '\n' + lines[i][0].slice(trimIndent);
            if (value[value.length - 1] !== '\n')
                value += '\n';
            break;
        default:
            value += '\n';
    }
    const end = start + header.length + scalar.source.length;
    return { value, type, comment: header.comment, range: [start, end, end] };
}
function parseBlockScalarHeader({ offset, props }, strict, onError) {
    /* istanbul ignore if should not happen */
    if (props[0].type !== 'block-scalar-header') {
        onError(props[0], 'IMPOSSIBLE', 'Block scalar header not found');
        return null;
    }
    const { source } = props[0];
    const mode = source[0];
    let indent = 0;
    let chomp = '';
    let error = -1;
    for (let i = 1; i < source.length; ++i) {
        const ch = source[i];
        if (!chomp && (ch === '-' || ch === '+'))
            chomp = ch;
        else {
            const n = Number(ch);
            if (!indent && n)
                indent = n;
            else if (error === -1)
                error = offset + i;
        }
    }
    if (error !== -1)
        onError(error, 'UNEXPECTED_TOKEN', `Block scalar header includes extra characters: ${source}`);
    let hasSpace = false;
    let comment = '';
    let length = source.length;
    for (let i = 1; i < props.length; ++i) {
        const token = props[i];
        switch (token.type) {
            case 'space':
                hasSpace = true;
            // fallthrough
            case 'newline':
                length += token.source.length;
                break;
            case 'comment':
                if (strict && !hasSpace) {
                    const message = 'Comments must be separated from other tokens by white space characters';
                    onError(token, 'MISSING_CHAR', message);
                }
                length += token.source.length;
                comment = token.source.substring(1);
                break;
            case 'error':
                onError(token, 'UNEXPECTED_TOKEN', token.message);
                length += token.source.length;
                break;
            /* istanbul ignore next should not happen */
            default: {
                const message = `Unexpected token in block scalar header: ${token.type}`;
                onError(token, 'UNEXPECTED_TOKEN', message);
                const ts = token.source;
                if (ts && typeof ts === 'string')
                    length += ts.length;
            }
        }
    }
    return { mode, indent, chomp, comment, length };
}
/** @returns Array of lines split up as `[indent, content]` */
function splitLines(source) {
    const split = source.split(/\n( *)/);
    const first = split[0];
    const m = first.match(/^( *)/);
    const line0 = m?.[1]
        ? [m[1], first.slice(m[1].length)]
        : ['', first];
    const lines = [line0];
    for (let i = 1; i < split.length; i += 2)
        lines.push([split[i], split[i + 1]]);
    return lines;
}

exports.resolveBlockScalar = resolveBlockScalar;


/***/ }),

/***/ 6606:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var YAMLSeq = __nccwpck_require__(6367);
var resolveProps = __nccwpck_require__(5479);
var utilFlowIndentCheck = __nccwpck_require__(1267);

function resolveBlockSeq({ composeNode, composeEmptyNode }, ctx, bs, onError, tag) {
    const NodeClass = tag?.nodeClass ?? YAMLSeq.YAMLSeq;
    const seq = new NodeClass(ctx.schema);
    if (ctx.atRoot)
        ctx.atRoot = false;
    if (ctx.atKey)
        ctx.atKey = false;
    let offset = bs.offset;
    let commentEnd = null;
    for (const { start, value } of bs.items) {
        const props = resolveProps.resolveProps(start, {
            indicator: 'seq-item-ind',
            next: value,
            offset,
            onError,
            parentIndent: bs.indent,
            startOnNewline: true
        });
        if (!props.found) {
            if (props.anchor || props.tag || value) {
                if (value?.type === 'block-seq')
                    onError(props.end, 'BAD_INDENT', 'All sequence items must start at the same column');
                else
                    onError(offset, 'MISSING_CHAR', 'Sequence item without - indicator');
            }
            else {
                commentEnd = props.end;
                if (props.comment)
                    seq.comment = props.comment;
                continue;
            }
        }
        const node = value
            ? composeNode(ctx, value, props, onError)
            : composeEmptyNode(ctx, props.end, start, null, props, onError);
        if (ctx.schema.compat)
            utilFlowIndentCheck.flowIndentCheck(bs.indent, value, onError);
        offset = node.range[2];
        seq.items.push(node);
    }
    seq.range = [bs.offset, offset, commentEnd ?? offset];
    return seq;
}

exports.resolveBlockSeq = resolveBlockSeq;


/***/ }),

/***/ 76:
/***/ ((__unused_webpack_module, exports) => {



function resolveEnd(end, offset, reqSpace, onError) {
    let comment = '';
    if (end) {
        let hasSpace = false;
        let sep = '';
        for (const token of end) {
            const { source, type } = token;
            switch (type) {
                case 'space':
                    hasSpace = true;
                    break;
                case 'comment': {
                    if (reqSpace && !hasSpace)
                        onError(token, 'MISSING_CHAR', 'Comments must be separated from other tokens by white space characters');
                    const cb = source.substring(1) || ' ';
                    if (!comment)
                        comment = cb;
                    else
                        comment += sep + cb;
                    sep = '';
                    break;
                }
                case 'newline':
                    if (comment)
                        sep += source;
                    hasSpace = true;
                    break;
                default:
                    onError(token, 'UNEXPECTED_TOKEN', `Unexpected ${type} at node end`);
            }
            offset += source.length;
        }
    }
    return { comment, offset };
}

exports.resolveEnd = resolveEnd;


/***/ }),

/***/ 70:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var Pair = __nccwpck_require__(5325);
var YAMLMap = __nccwpck_require__(246);
var YAMLSeq = __nccwpck_require__(6367);
var resolveEnd = __nccwpck_require__(76);
var resolveProps = __nccwpck_require__(5479);
var utilContainsNewline = __nccwpck_require__(4699);
var utilMapIncludes = __nccwpck_require__(4115);

const blockMsg = 'Block collections are not allowed within flow collections';
const isBlock = (token) => token && (token.type === 'block-map' || token.type === 'block-seq');
function resolveFlowCollection({ composeNode, composeEmptyNode }, ctx, fc, onError, tag) {
    const isMap = fc.start.source === '{';
    const fcName = isMap ? 'flow map' : 'flow sequence';
    const NodeClass = (tag?.nodeClass ?? (isMap ? YAMLMap.YAMLMap : YAMLSeq.YAMLSeq));
    const coll = new NodeClass(ctx.schema);
    coll.flow = true;
    const atRoot = ctx.atRoot;
    if (atRoot)
        ctx.atRoot = false;
    if (ctx.atKey)
        ctx.atKey = false;
    let offset = fc.offset + fc.start.source.length;
    for (let i = 0; i < fc.items.length; ++i) {
        const collItem = fc.items[i];
        const { start, key, sep, value } = collItem;
        const props = resolveProps.resolveProps(start, {
            flow: fcName,
            indicator: 'explicit-key-ind',
            next: key ?? sep?.[0],
            offset,
            onError,
            parentIndent: fc.indent,
            startOnNewline: false
        });
        if (!props.found) {
            if (!props.anchor && !props.tag && !sep && !value) {
                if (i === 0 && props.comma)
                    onError(props.comma, 'UNEXPECTED_TOKEN', `Unexpected , in ${fcName}`);
                else if (i < fc.items.length - 1)
                    onError(props.start, 'UNEXPECTED_TOKEN', `Unexpected empty item in ${fcName}`);
                if (props.comment) {
                    if (coll.comment)
                        coll.comment += '\n' + props.comment;
                    else
                        coll.comment = props.comment;
                }
                offset = props.end;
                continue;
            }
            if (!isMap && ctx.options.strict && utilContainsNewline.containsNewline(key))
                onError(key, // checked by containsNewline()
                'MULTILINE_IMPLICIT_KEY', 'Implicit keys of flow sequence pairs need to be on a single line');
        }
        if (i === 0) {
            if (props.comma)
                onError(props.comma, 'UNEXPECTED_TOKEN', `Unexpected , in ${fcName}`);
        }
        else {
            if (!props.comma)
                onError(props.start, 'MISSING_CHAR', `Missing , between ${fcName} items`);
            if (props.comment) {
                let prevItemComment = '';
                loop: for (const st of start) {
                    switch (st.type) {
                        case 'comma':
                        case 'space':
                            break;
                        case 'comment':
                            prevItemComment = st.source.substring(1);
                            break loop;
                        default:
                            break loop;
                    }
                }
                if (prevItemComment) {
                    let prev = coll.items[coll.items.length - 1];
                    if (identity.isPair(prev))
                        prev = prev.value ?? prev.key;
                    if (prev.comment)
                        prev.comment += '\n' + prevItemComment;
                    else
                        prev.comment = prevItemComment;
                    props.comment = props.comment.substring(prevItemComment.length + 1);
                }
            }
        }
        if (!isMap && !sep && !props.found) {
            // item is a value in a seq
            // → key & sep are empty, start does not include ? or :
            const valueNode = value
                ? composeNode(ctx, value, props, onError)
                : composeEmptyNode(ctx, props.end, sep, null, props, onError);
            coll.items.push(valueNode);
            offset = valueNode.range[2];
            if (isBlock(value))
                onError(valueNode.range, 'BLOCK_IN_FLOW', blockMsg);
        }
        else {
            // item is a key+value pair
            // key value
            ctx.atKey = true;
            const keyStart = props.end;
            const keyNode = key
                ? composeNode(ctx, key, props, onError)
                : composeEmptyNode(ctx, keyStart, start, null, props, onError);
            if (isBlock(key))
                onError(keyNode.range, 'BLOCK_IN_FLOW', blockMsg);
            ctx.atKey = false;
            // value properties
            const valueProps = resolveProps.resolveProps(sep ?? [], {
                flow: fcName,
                indicator: 'map-value-ind',
                next: value,
                offset: keyNode.range[2],
                onError,
                parentIndent: fc.indent,
                startOnNewline: false
            });
            if (valueProps.found) {
                if (!isMap && !props.found && ctx.options.strict) {
                    if (sep)
                        for (const st of sep) {
                            if (st === valueProps.found)
                                break;
                            if (st.type === 'newline') {
                                onError(st, 'MULTILINE_IMPLICIT_KEY', 'Implicit keys of flow sequence pairs need to be on a single line');
                                break;
                            }
                        }
                    if (props.start < valueProps.found.offset - 1024)
                        onError(valueProps.found, 'KEY_OVER_1024_CHARS', 'The : indicator must be at most 1024 chars after the start of an implicit flow sequence key');
                }
            }
            else if (value) {
                if ('source' in value && value.source?.[0] === ':')
                    onError(value, 'MISSING_CHAR', `Missing space after : in ${fcName}`);
                else
                    onError(valueProps.start, 'MISSING_CHAR', `Missing , or : between ${fcName} items`);
            }
            // value value
            const valueNode = value
                ? composeNode(ctx, value, valueProps, onError)
                : valueProps.found
                    ? composeEmptyNode(ctx, valueProps.end, sep, null, valueProps, onError)
                    : null;
            if (valueNode) {
                if (isBlock(value))
                    onError(valueNode.range, 'BLOCK_IN_FLOW', blockMsg);
            }
            else if (valueProps.comment) {
                if (keyNode.comment)
                    keyNode.comment += '\n' + valueProps.comment;
                else
                    keyNode.comment = valueProps.comment;
            }
            const pair = new Pair.Pair(keyNode, valueNode);
            if (ctx.options.keepSourceTokens)
                pair.srcToken = collItem;
            if (isMap) {
                const map = coll;
                if (utilMapIncludes.mapIncludes(ctx, map.items, keyNode))
                    onError(keyStart, 'DUPLICATE_KEY', 'Map keys must be unique');
                map.items.push(pair);
            }
            else {
                const map = new YAMLMap.YAMLMap(ctx.schema);
                map.flow = true;
                map.items.push(pair);
                const endRange = (valueNode ?? keyNode).range;
                map.range = [keyNode.range[0], endRange[1], endRange[2]];
                coll.items.push(map);
            }
            offset = valueNode ? valueNode.range[2] : valueProps.end;
        }
    }
    const expectedEnd = isMap ? '}' : ']';
    const [ce, ...ee] = fc.end;
    let cePos = offset;
    if (ce?.source === expectedEnd)
        cePos = ce.offset + ce.source.length;
    else {
        const name = fcName[0].toUpperCase() + fcName.substring(1);
        const msg = atRoot
            ? `${name} must end with a ${expectedEnd}`
            : `${name} in block collection must be sufficiently indented and end with a ${expectedEnd}`;
        onError(offset, atRoot ? 'MISSING_CHAR' : 'BAD_INDENT', msg);
        if (ce && ce.source.length !== 1)
            ee.unshift(ce);
    }
    if (ee.length > 0) {
        const end = resolveEnd.resolveEnd(ee, cePos, ctx.options.strict, onError);
        if (end.comment) {
            if (coll.comment)
                coll.comment += '\n' + end.comment;
            else
                coll.comment = end.comment;
        }
        coll.range = [fc.offset, cePos, end.offset];
    }
    else {
        coll.range = [fc.offset, cePos, cePos];
    }
    return coll;
}

exports.resolveFlowCollection = resolveFlowCollection;


/***/ }),

/***/ 1834:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);
var resolveEnd = __nccwpck_require__(76);

function resolveFlowScalar(scalar, strict, onError) {
    const { offset, type, source, end } = scalar;
    let _type;
    let value;
    const _onError = (rel, code, msg) => onError(offset + rel, code, msg);
    switch (type) {
        case 'scalar':
            _type = Scalar.Scalar.PLAIN;
            value = plainValue(source, _onError);
            break;
        case 'single-quoted-scalar':
            _type = Scalar.Scalar.QUOTE_SINGLE;
            value = singleQuotedValue(source, _onError);
            break;
        case 'double-quoted-scalar':
            _type = Scalar.Scalar.QUOTE_DOUBLE;
            value = doubleQuotedValue(source, _onError);
            break;
        /* istanbul ignore next should not happen */
        default:
            onError(scalar, 'UNEXPECTED_TOKEN', `Expected a flow scalar value, but found: ${type}`);
            return {
                value: '',
                type: null,
                comment: '',
                range: [offset, offset + source.length, offset + source.length]
            };
    }
    const valueEnd = offset + source.length;
    const re = resolveEnd.resolveEnd(end, valueEnd, strict, onError);
    return {
        value,
        type: _type,
        comment: re.comment,
        range: [offset, valueEnd, re.offset]
    };
}
function plainValue(source, onError) {
    let badChar = '';
    switch (source[0]) {
        /* istanbul ignore next should not happen */
        case '\t':
            badChar = 'a tab character';
            break;
        case ',':
            badChar = 'flow indicator character ,';
            break;
        case '%':
            badChar = 'directive indicator character %';
            break;
        case '|':
        case '>': {
            badChar = `block scalar indicator ${source[0]}`;
            break;
        }
        case '@':
        case '`': {
            badChar = `reserved character ${source[0]}`;
            break;
        }
    }
    if (badChar)
        onError(0, 'BAD_SCALAR_START', `Plain value cannot start with ${badChar}`);
    return foldLines(source);
}
function singleQuotedValue(source, onError) {
    if (source[source.length - 1] !== "'" || source.length === 1)
        onError(source.length, 'MISSING_CHAR', "Missing closing 'quote");
    return foldLines(source.slice(1, -1)).replace(/''/g, "'");
}
function foldLines(source) {
    /**
     * The negative lookbehind here and in the `re` RegExp is to
     * prevent causing a polynomial search time in certain cases.
     *
     * The try-catch is for Safari, which doesn't support this yet:
     * https://caniuse.com/js-regexp-lookbehind
     */
    let first, line;
    try {
        first = new RegExp('(.*?)(?<![ \t])[ \t]*\r?\n', 'sy');
        line = new RegExp('[ \t]*(.*?)(?:(?<![ \t])[ \t]*)?\r?\n', 'sy');
    }
    catch {
        first = /(.*?)[ \t]*\r?\n/sy;
        line = /[ \t]*(.*?)[ \t]*\r?\n/sy;
    }
    let match = first.exec(source);
    if (!match)
        return source;
    let res = match[1];
    let sep = ' ';
    let pos = first.lastIndex;
    line.lastIndex = pos;
    while ((match = line.exec(source))) {
        if (match[1] === '') {
            if (sep === '\n')
                res += sep;
            else
                sep = '\n';
        }
        else {
            res += sep + match[1];
            sep = ' ';
        }
        pos = line.lastIndex;
    }
    const last = /[ \t]*(.*)/sy;
    last.lastIndex = pos;
    match = last.exec(source);
    return res + sep + (match?.[1] ?? '');
}
function doubleQuotedValue(source, onError) {
    let res = '';
    for (let i = 1; i < source.length - 1; ++i) {
        const ch = source[i];
        if (ch === '\r' && source[i + 1] === '\n')
            continue;
        if (ch === '\n') {
            const { fold, offset } = foldNewline(source, i);
            res += fold;
            i = offset;
        }
        else if (ch === '\\') {
            let next = source[++i];
            const cc = escapeCodes[next];
            if (cc)
                res += cc;
            else if (next === '\n') {
                // skip escaped newlines, but still trim the following line
                next = source[i + 1];
                while (next === ' ' || next === '\t')
                    next = source[++i + 1];
            }
            else if (next === '\r' && source[i + 1] === '\n') {
                // skip escaped CRLF newlines, but still trim the following line
                next = source[++i + 1];
                while (next === ' ' || next === '\t')
                    next = source[++i + 1];
            }
            else if (next === 'x' || next === 'u' || next === 'U') {
                const length = { x: 2, u: 4, U: 8 }[next];
                res += parseCharCode(source, i + 1, length, onError);
                i += length;
            }
            else {
                const raw = source.substr(i - 1, 2);
                onError(i - 1, 'BAD_DQ_ESCAPE', `Invalid escape sequence ${raw}`);
                res += raw;
            }
        }
        else if (ch === ' ' || ch === '\t') {
            // trim trailing whitespace
            const wsStart = i;
            let next = source[i + 1];
            while (next === ' ' || next === '\t')
                next = source[++i + 1];
            if (next !== '\n' && !(next === '\r' && source[i + 2] === '\n'))
                res += i > wsStart ? source.slice(wsStart, i + 1) : ch;
        }
        else {
            res += ch;
        }
    }
    if (source[source.length - 1] !== '"' || source.length === 1)
        onError(source.length, 'MISSING_CHAR', 'Missing closing "quote');
    return res;
}
/**
 * Fold a single newline into a space, multiple newlines to N - 1 newlines.
 * Presumes `source[offset] === '\n'`
 */
function foldNewline(source, offset) {
    let fold = '';
    let ch = source[offset + 1];
    while (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        if (ch === '\r' && source[offset + 2] !== '\n')
            break;
        if (ch === '\n')
            fold += '\n';
        offset += 1;
        ch = source[offset + 1];
    }
    if (!fold)
        fold = ' ';
    return { fold, offset };
}
const escapeCodes = {
    '0': '\0', // null character
    a: '\x07', // bell character
    b: '\b', // backspace
    e: '\x1b', // escape character
    f: '\f', // form feed
    n: '\n', // line feed
    r: '\r', // carriage return
    t: '\t', // horizontal tab
    v: '\v', // vertical tab
    N: '\u0085', // Unicode next line
    _: '\u00a0', // Unicode non-breaking space
    L: '\u2028', // Unicode line separator
    P: '\u2029', // Unicode paragraph separator
    ' ': ' ',
    '"': '"',
    '/': '/',
    '\\': '\\',
    '\t': '\t'
};
function parseCharCode(source, offset, length, onError) {
    const cc = source.substr(offset, length);
    const ok = cc.length === length && /^[0-9a-fA-F]+$/.test(cc);
    const code = ok ? parseInt(cc, 16) : NaN;
    if (isNaN(code)) {
        const raw = source.substr(offset - 2, length + 2);
        onError(offset - 2, 'BAD_DQ_ESCAPE', `Invalid escape sequence ${raw}`);
        return raw;
    }
    return String.fromCodePoint(code);
}

exports.resolveFlowScalar = resolveFlowScalar;


/***/ }),

/***/ 5479:
/***/ ((__unused_webpack_module, exports) => {



function resolveProps(tokens, { flow, indicator, next, offset, onError, parentIndent, startOnNewline }) {
    let spaceBefore = false;
    let atNewline = startOnNewline;
    let hasSpace = startOnNewline;
    let comment = '';
    let commentSep = '';
    let hasNewline = false;
    let reqSpace = false;
    let tab = null;
    let anchor = null;
    let tag = null;
    let newlineAfterProp = null;
    let comma = null;
    let found = null;
    let start = null;
    for (const token of tokens) {
        if (reqSpace) {
            if (token.type !== 'space' &&
                token.type !== 'newline' &&
                token.type !== 'comma')
                onError(token.offset, 'MISSING_CHAR', 'Tags and anchors must be separated from the next token by white space');
            reqSpace = false;
        }
        if (tab) {
            if (atNewline && token.type !== 'comment' && token.type !== 'newline') {
                onError(tab, 'TAB_AS_INDENT', 'Tabs are not allowed as indentation');
            }
            tab = null;
        }
        switch (token.type) {
            case 'space':
                // At the doc level, tabs at line start may be parsed
                // as leading white space rather than indentation.
                // In a flow collection, only the parser handles indent.
                if (!flow &&
                    (indicator !== 'doc-start' || next?.type !== 'flow-collection') &&
                    token.source.includes('\t')) {
                    tab = token;
                }
                hasSpace = true;
                break;
            case 'comment': {
                if (!hasSpace)
                    onError(token, 'MISSING_CHAR', 'Comments must be separated from other tokens by white space characters');
                const cb = token.source.substring(1) || ' ';
                if (!comment)
                    comment = cb;
                else
                    comment += commentSep + cb;
                commentSep = '';
                atNewline = false;
                break;
            }
            case 'newline':
                if (atNewline) {
                    if (comment)
                        comment += token.source;
                    else if (!found || indicator !== 'seq-item-ind')
                        spaceBefore = true;
                }
                else
                    commentSep += token.source;
                atNewline = true;
                hasNewline = true;
                if (anchor || tag)
                    newlineAfterProp = token;
                hasSpace = true;
                break;
            case 'anchor':
                if (anchor)
                    onError(token, 'MULTIPLE_ANCHORS', 'A node can have at most one anchor');
                if (token.source.endsWith(':'))
                    onError(token.offset + token.source.length - 1, 'BAD_ALIAS', 'Anchor ending in : is ambiguous', true);
                anchor = token;
                start ?? (start = token.offset);
                atNewline = false;
                hasSpace = false;
                reqSpace = true;
                break;
            case 'tag': {
                if (tag)
                    onError(token, 'MULTIPLE_TAGS', 'A node can have at most one tag');
                tag = token;
                start ?? (start = token.offset);
                atNewline = false;
                hasSpace = false;
                reqSpace = true;
                break;
            }
            case indicator:
                // Could here handle preceding comments differently
                if (anchor || tag)
                    onError(token, 'BAD_PROP_ORDER', `Anchors and tags must be after the ${token.source} indicator`);
                if (found)
                    onError(token, 'UNEXPECTED_TOKEN', `Unexpected ${token.source} in ${flow ?? 'collection'}`);
                found = token;
                atNewline =
                    indicator === 'seq-item-ind' || indicator === 'explicit-key-ind';
                hasSpace = false;
                break;
            case 'comma':
                if (flow) {
                    if (comma)
                        onError(token, 'UNEXPECTED_TOKEN', `Unexpected , in ${flow}`);
                    comma = token;
                    atNewline = false;
                    hasSpace = false;
                    break;
                }
            // else fallthrough
            default:
                onError(token, 'UNEXPECTED_TOKEN', `Unexpected ${token.type} token`);
                atNewline = false;
                hasSpace = false;
        }
    }
    const last = tokens[tokens.length - 1];
    const end = last ? last.offset + last.source.length : offset;
    if (reqSpace &&
        next &&
        next.type !== 'space' &&
        next.type !== 'newline' &&
        next.type !== 'comma' &&
        (next.type !== 'scalar' || next.source !== '')) {
        onError(next.offset, 'MISSING_CHAR', 'Tags and anchors must be separated from the next token by white space');
    }
    if (tab &&
        ((atNewline && tab.indent <= parentIndent) ||
            next?.type === 'block-map' ||
            next?.type === 'block-seq'))
        onError(tab, 'TAB_AS_INDENT', 'Tabs are not allowed as indentation');
    return {
        comma,
        found,
        spaceBefore,
        comment,
        hasNewline,
        anchor,
        tag,
        newlineAfterProp,
        end,
        start: start ?? end
    };
}

exports.resolveProps = resolveProps;


/***/ }),

/***/ 4699:
/***/ ((__unused_webpack_module, exports) => {



function containsNewline(key) {
    if (!key)
        return null;
    switch (key.type) {
        case 'alias':
        case 'scalar':
        case 'double-quoted-scalar':
        case 'single-quoted-scalar':
            if (key.source.includes('\n'))
                return true;
            if (key.end)
                for (const st of key.end)
                    if (st.type === 'newline')
                        return true;
            return false;
        case 'flow-collection':
            for (const it of key.items) {
                for (const st of it.start)
                    if (st.type === 'newline')
                        return true;
                if (it.sep)
                    for (const st of it.sep)
                        if (st.type === 'newline')
                            return true;
                if (containsNewline(it.key) || containsNewline(it.value))
                    return true;
            }
            return false;
        default:
            return true;
    }
}

exports.containsNewline = containsNewline;


/***/ }),

/***/ 7751:
/***/ ((__unused_webpack_module, exports) => {



function emptyScalarPosition(offset, before, pos) {
    if (before) {
        pos ?? (pos = before.length);
        for (let i = pos - 1; i >= 0; --i) {
            let st = before[i];
            switch (st.type) {
                case 'space':
                case 'comment':
                case 'newline':
                    offset -= st.source.length;
                    continue;
            }
            // Technically, an empty scalar is immediately after the last non-empty
            // node, but it's more useful to place it after any whitespace.
            st = before[++i];
            while (st?.type === 'space') {
                offset += st.source.length;
                st = before[++i];
            }
            break;
        }
    }
    return offset;
}

exports.emptyScalarPosition = emptyScalarPosition;


/***/ }),

/***/ 1267:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var utilContainsNewline = __nccwpck_require__(4699);

function flowIndentCheck(indent, fc, onError) {
    if (fc?.type === 'flow-collection') {
        const end = fc.end[0];
        if (end.indent === indent &&
            (end.source === ']' || end.source === '}') &&
            utilContainsNewline.containsNewline(fc)) {
            const msg = 'Flow end indicator should be more indented than parent';
            onError(end, 'BAD_INDENT', msg, true);
        }
    }
}

exports.flowIndentCheck = flowIndentCheck;


/***/ }),

/***/ 4115:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);

function mapIncludes(ctx, items, search) {
    const { uniqueKeys } = ctx.options;
    if (uniqueKeys === false)
        return false;
    const isEqual = typeof uniqueKeys === 'function'
        ? uniqueKeys
        : (a, b) => a === b || (identity.isScalar(a) && identity.isScalar(b) && a.value === b.value);
    return items.some(pair => isEqual(pair.key, search));
}

exports.mapIncludes = mapIncludes;


/***/ }),

/***/ 2893:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Alias = __nccwpck_require__(5329);
var Collection = __nccwpck_require__(7509);
var identity = __nccwpck_require__(695);
var Pair = __nccwpck_require__(5325);
var toJS = __nccwpck_require__(3339);
var Schema = __nccwpck_require__(6800);
var stringifyDocument = __nccwpck_require__(5661);
var anchors = __nccwpck_require__(7756);
var applyReviver = __nccwpck_require__(1213);
var createNode = __nccwpck_require__(8964);
var directives = __nccwpck_require__(7566);

class Document {
    constructor(value, replacer, options) {
        /** A comment before this Document */
        this.commentBefore = null;
        /** A comment immediately after this Document */
        this.comment = null;
        /** Errors encountered during parsing. */
        this.errors = [];
        /** Warnings encountered during parsing. */
        this.warnings = [];
        Object.defineProperty(this, identity.NODE_TYPE, { value: identity.DOC });
        let _replacer = null;
        if (typeof replacer === 'function' || Array.isArray(replacer)) {
            _replacer = replacer;
        }
        else if (options === undefined && replacer) {
            options = replacer;
            replacer = undefined;
        }
        const opt = Object.assign({
            intAsBigInt: false,
            keepSourceTokens: false,
            logLevel: 'warn',
            prettyErrors: true,
            strict: true,
            stringKeys: false,
            uniqueKeys: true,
            version: '1.2'
        }, options);
        this.options = opt;
        let { version } = opt;
        if (options?._directives) {
            this.directives = options._directives.atDocument();
            if (this.directives.yaml.explicit)
                version = this.directives.yaml.version;
        }
        else
            this.directives = new directives.Directives({ version });
        this.setSchema(version, options);
        // @ts-expect-error We can't really know that this matches Contents.
        this.contents =
            value === undefined ? null : this.createNode(value, _replacer, options);
    }
    /**
     * Create a deep copy of this Document and its contents.
     *
     * Custom Node values that inherit from `Object` still refer to their original instances.
     */
    clone() {
        const copy = Object.create(Document.prototype, {
            [identity.NODE_TYPE]: { value: identity.DOC }
        });
        copy.commentBefore = this.commentBefore;
        copy.comment = this.comment;
        copy.errors = this.errors.slice();
        copy.warnings = this.warnings.slice();
        copy.options = Object.assign({}, this.options);
        if (this.directives)
            copy.directives = this.directives.clone();
        copy.schema = this.schema.clone();
        // @ts-expect-error We can't really know that this matches Contents.
        copy.contents = identity.isNode(this.contents)
            ? this.contents.clone(copy.schema)
            : this.contents;
        if (this.range)
            copy.range = this.range.slice();
        return copy;
    }
    /** Adds a value to the document. */
    add(value) {
        if (assertCollection(this.contents))
            this.contents.add(value);
    }
    /** Adds a value to the document. */
    addIn(path, value) {
        if (assertCollection(this.contents))
            this.contents.addIn(path, value);
    }
    /**
     * Create a new `Alias` node, ensuring that the target `node` has the required anchor.
     *
     * If `node` already has an anchor, `name` is ignored.
     * Otherwise, the `node.anchor` value will be set to `name`,
     * or if an anchor with that name is already present in the document,
     * `name` will be used as a prefix for a new unique anchor.
     * If `name` is undefined, the generated anchor will use 'a' as a prefix.
     */
    createAlias(node, name) {
        if (!node.anchor) {
            const prev = anchors.anchorNames(this);
            node.anchor =
                // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
                !name || prev.has(name) ? anchors.findNewAnchor(name || 'a', prev) : name;
        }
        return new Alias.Alias(node.anchor);
    }
    createNode(value, replacer, options) {
        let _replacer = undefined;
        if (typeof replacer === 'function') {
            value = replacer.call({ '': value }, '', value);
            _replacer = replacer;
        }
        else if (Array.isArray(replacer)) {
            const keyToStr = (v) => typeof v === 'number' || v instanceof String || v instanceof Number;
            const asStr = replacer.filter(keyToStr).map(String);
            if (asStr.length > 0)
                replacer = replacer.concat(asStr);
            _replacer = replacer;
        }
        else if (options === undefined && replacer) {
            options = replacer;
            replacer = undefined;
        }
        const { aliasDuplicateObjects, anchorPrefix, flow, keepUndefined, onTagObj, tag } = options ?? {};
        const { onAnchor, setAnchors, sourceObjects } = anchors.createNodeAnchors(this, 
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        anchorPrefix || 'a');
        const ctx = {
            aliasDuplicateObjects: aliasDuplicateObjects ?? true,
            keepUndefined: keepUndefined ?? false,
            onAnchor,
            onTagObj,
            replacer: _replacer,
            schema: this.schema,
            sourceObjects
        };
        const node = createNode.createNode(value, tag, ctx);
        if (flow && identity.isCollection(node))
            node.flow = true;
        setAnchors();
        return node;
    }
    /**
     * Convert a key and a value into a `Pair` using the current schema,
     * recursively wrapping all values as `Scalar` or `Collection` nodes.
     */
    createPair(key, value, options = {}) {
        const k = this.createNode(key, null, options);
        const v = this.createNode(value, null, options);
        return new Pair.Pair(k, v);
    }
    /**
     * Removes a value from the document.
     * @returns `true` if the item was found and removed.
     */
    delete(key) {
        return assertCollection(this.contents) ? this.contents.delete(key) : false;
    }
    /**
     * Removes a value from the document.
     * @returns `true` if the item was found and removed.
     */
    deleteIn(path) {
        if (Collection.isEmptyPath(path)) {
            if (this.contents == null)
                return false;
            // @ts-expect-error Presumed impossible if Strict extends false
            this.contents = null;
            return true;
        }
        return assertCollection(this.contents)
            ? this.contents.deleteIn(path)
            : false;
    }
    /**
     * Returns item at `key`, or `undefined` if not found. By default unwraps
     * scalar values from their surrounding node; to disable set `keepScalar` to
     * `true` (collections are always returned intact).
     */
    get(key, keepScalar) {
        return identity.isCollection(this.contents)
            ? this.contents.get(key, keepScalar)
            : undefined;
    }
    /**
     * Returns item at `path`, or `undefined` if not found. By default unwraps
     * scalar values from their surrounding node; to disable set `keepScalar` to
     * `true` (collections are always returned intact).
     */
    getIn(path, keepScalar) {
        if (Collection.isEmptyPath(path))
            return !keepScalar && identity.isScalar(this.contents)
                ? this.contents.value
                : this.contents;
        return identity.isCollection(this.contents)
            ? this.contents.getIn(path, keepScalar)
            : undefined;
    }
    /**
     * Checks if the document includes a value with the key `key`.
     */
    has(key) {
        return identity.isCollection(this.contents) ? this.contents.has(key) : false;
    }
    /**
     * Checks if the document includes a value at `path`.
     */
    hasIn(path) {
        if (Collection.isEmptyPath(path))
            return this.contents !== undefined;
        return identity.isCollection(this.contents) ? this.contents.hasIn(path) : false;
    }
    /**
     * Sets a value in this document. For `!!set`, `value` needs to be a
     * boolean to add/remove the item from the set.
     */
    set(key, value) {
        if (this.contents == null) {
            // @ts-expect-error We can't really know that this matches Contents.
            this.contents = Collection.collectionFromPath(this.schema, [key], value);
        }
        else if (assertCollection(this.contents)) {
            this.contents.set(key, value);
        }
    }
    /**
     * Sets a value in this document. For `!!set`, `value` needs to be a
     * boolean to add/remove the item from the set.
     */
    setIn(path, value) {
        if (Collection.isEmptyPath(path)) {
            // @ts-expect-error We can't really know that this matches Contents.
            this.contents = value;
        }
        else if (this.contents == null) {
            // @ts-expect-error We can't really know that this matches Contents.
            this.contents = Collection.collectionFromPath(this.schema, Array.from(path), value);
        }
        else if (assertCollection(this.contents)) {
            this.contents.setIn(path, value);
        }
    }
    /**
     * Change the YAML version and schema used by the document.
     * A `null` version disables support for directives, explicit tags, anchors, and aliases.
     * It also requires the `schema` option to be given as a `Schema` instance value.
     *
     * Overrides all previously set schema options.
     */
    setSchema(version, options = {}) {
        if (typeof version === 'number')
            version = String(version);
        let opt;
        switch (version) {
            case '1.1':
                if (this.directives)
                    this.directives.yaml.version = '1.1';
                else
                    this.directives = new directives.Directives({ version: '1.1' });
                opt = { resolveKnownTags: false, schema: 'yaml-1.1' };
                break;
            case '1.2':
            case 'next':
                if (this.directives)
                    this.directives.yaml.version = version;
                else
                    this.directives = new directives.Directives({ version });
                opt = { resolveKnownTags: true, schema: 'core' };
                break;
            case null:
                if (this.directives)
                    delete this.directives;
                opt = null;
                break;
            default: {
                const sv = JSON.stringify(version);
                throw new Error(`Expected '1.1', '1.2' or null as first argument, but found: ${sv}`);
            }
        }
        // Not using `instanceof Schema` to allow for duck typing
        if (options.schema instanceof Object)
            this.schema = options.schema;
        else if (opt)
            this.schema = new Schema.Schema(Object.assign(opt, options));
        else
            throw new Error(`With a null YAML version, the { schema: Schema } option is required`);
    }
    // json & jsonArg are only used from toJSON()
    toJS({ json, jsonArg, mapAsMap, maxAliasCount, onAnchor, reviver } = {}) {
        const ctx = {
            anchors: new Map(),
            doc: this,
            keep: !json,
            mapAsMap: mapAsMap === true,
            mapKeyWarned: false,
            maxAliasCount: typeof maxAliasCount === 'number' ? maxAliasCount : 100
        };
        const res = toJS.toJS(this.contents, jsonArg ?? '', ctx);
        if (typeof onAnchor === 'function')
            for (const { count, res } of ctx.anchors.values())
                onAnchor(res, count);
        return typeof reviver === 'function'
            ? applyReviver.applyReviver(reviver, { '': res }, '', res)
            : res;
    }
    /**
     * A JSON representation of the document `contents`.
     *
     * @param jsonArg Used by `JSON.stringify` to indicate the array index or
     *   property name.
     */
    toJSON(jsonArg, onAnchor) {
        return this.toJS({ json: true, jsonArg, mapAsMap: false, onAnchor });
    }
    /** A YAML representation of the document. */
    toString(options = {}) {
        if (this.errors.length > 0)
            throw new Error('Document with errors cannot be stringified');
        if ('indent' in options &&
            (!Number.isInteger(options.indent) || Number(options.indent) <= 0)) {
            const s = JSON.stringify(options.indent);
            throw new Error(`"indent" option must be a positive integer, not ${s}`);
        }
        return stringifyDocument.stringifyDocument(this, options);
    }
}
function assertCollection(contents) {
    if (identity.isCollection(contents))
        return true;
    throw new Error('Expected a YAML collection as document contents');
}

exports.Document = Document;


/***/ }),

/***/ 7756:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var visit = __nccwpck_require__(8604);

/**
 * Verify that the input string is a valid anchor.
 *
 * Will throw on errors.
 */
function anchorIsValid(anchor) {
    if (/[\x00-\x19\s,[\]{}]/.test(anchor)) {
        const sa = JSON.stringify(anchor);
        const msg = `Anchor must not contain whitespace or control characters: ${sa}`;
        throw new Error(msg);
    }
    return true;
}
function anchorNames(root) {
    const anchors = new Set();
    visit.visit(root, {
        Value(_key, node) {
            if (node.anchor)
                anchors.add(node.anchor);
        }
    });
    return anchors;
}
/** Find a new anchor name with the given `prefix` and a one-indexed suffix. */
function findNewAnchor(prefix, exclude) {
    for (let i = 1; true; ++i) {
        const name = `${prefix}${i}`;
        if (!exclude.has(name))
            return name;
    }
}
function createNodeAnchors(doc, prefix) {
    const aliasObjects = [];
    const sourceObjects = new Map();
    let prevAnchors = null;
    return {
        onAnchor: (source) => {
            aliasObjects.push(source);
            prevAnchors ?? (prevAnchors = anchorNames(doc));
            const anchor = findNewAnchor(prefix, prevAnchors);
            prevAnchors.add(anchor);
            return anchor;
        },
        /**
         * With circular references, the source node is only resolved after all
         * of its child nodes are. This is why anchors are set only after all of
         * the nodes have been created.
         */
        setAnchors: () => {
            for (const source of aliasObjects) {
                const ref = sourceObjects.get(source);
                if (typeof ref === 'object' &&
                    ref.anchor &&
                    (identity.isScalar(ref.node) || identity.isCollection(ref.node))) {
                    ref.node.anchor = ref.anchor;
                }
                else {
                    const error = new Error('Failed to resolve repeated object (this should not happen)');
                    error.source = source;
                    throw error;
                }
            }
        },
        sourceObjects
    };
}

exports.anchorIsValid = anchorIsValid;
exports.anchorNames = anchorNames;
exports.createNodeAnchors = createNodeAnchors;
exports.findNewAnchor = findNewAnchor;


/***/ }),

/***/ 1213:
/***/ ((__unused_webpack_module, exports) => {



/**
 * Applies the JSON.parse reviver algorithm as defined in the ECMA-262 spec,
 * in section 24.5.1.1 "Runtime Semantics: InternalizeJSONProperty" of the
 * 2021 edition: https://tc39.es/ecma262/#sec-json.parse
 *
 * Includes extensions for handling Map and Set objects.
 */
function applyReviver(reviver, obj, key, val) {
    if (val && typeof val === 'object') {
        if (Array.isArray(val)) {
            for (let i = 0, len = val.length; i < len; ++i) {
                const v0 = val[i];
                const v1 = applyReviver(reviver, val, String(i), v0);
                // eslint-disable-next-line @typescript-eslint/no-array-delete
                if (v1 === undefined)
                    delete val[i];
                else if (v1 !== v0)
                    val[i] = v1;
            }
        }
        else if (val instanceof Map) {
            for (const k of Array.from(val.keys())) {
                const v0 = val.get(k);
                const v1 = applyReviver(reviver, val, k, v0);
                if (v1 === undefined)
                    val.delete(k);
                else if (v1 !== v0)
                    val.set(k, v1);
            }
        }
        else if (val instanceof Set) {
            for (const v0 of Array.from(val)) {
                const v1 = applyReviver(reviver, val, v0, v0);
                if (v1 === undefined)
                    val.delete(v0);
                else if (v1 !== v0) {
                    val.delete(v0);
                    val.add(v1);
                }
            }
        }
        else {
            for (const [k, v0] of Object.entries(val)) {
                const v1 = applyReviver(reviver, val, k, v0);
                if (v1 === undefined)
                    delete val[k];
                else if (v1 !== v0)
                    val[k] = v1;
            }
        }
    }
    return reviver.call(obj, key, val);
}

exports.applyReviver = applyReviver;


/***/ }),

/***/ 8964:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Alias = __nccwpck_require__(5329);
var identity = __nccwpck_require__(695);
var Scalar = __nccwpck_require__(7653);

const defaultTagPrefix = 'tag:yaml.org,2002:';
function findTagObject(value, tagName, tags) {
    if (tagName) {
        const match = tags.filter(t => t.tag === tagName);
        const tagObj = match.find(t => !t.format) ?? match[0];
        if (!tagObj)
            throw new Error(`Tag ${tagName} not found`);
        return tagObj;
    }
    return tags.find(t => t.identify?.(value) && !t.format);
}
function createNode(value, tagName, ctx) {
    if (identity.isDocument(value))
        value = value.contents;
    if (identity.isNode(value))
        return value;
    if (identity.isPair(value)) {
        const map = ctx.schema[identity.MAP].createNode?.(ctx.schema, null, ctx);
        map.items.push(value);
        return map;
    }
    if (value instanceof String ||
        value instanceof Number ||
        value instanceof Boolean ||
        (typeof BigInt !== 'undefined' && value instanceof BigInt) // not supported everywhere
    ) {
        // https://tc39.es/ecma262/#sec-serializejsonproperty
        value = value.valueOf();
    }
    const { aliasDuplicateObjects, onAnchor, onTagObj, schema, sourceObjects } = ctx;
    // Detect duplicate references to the same object & use Alias nodes for all
    // after first. The `ref` wrapper allows for circular references to resolve.
    let ref = undefined;
    if (aliasDuplicateObjects && value && typeof value === 'object') {
        ref = sourceObjects.get(value);
        if (ref) {
            ref.anchor ?? (ref.anchor = onAnchor(value));
            return new Alias.Alias(ref.anchor);
        }
        else {
            ref = { anchor: null, node: null };
            sourceObjects.set(value, ref);
        }
    }
    if (tagName?.startsWith('!!'))
        tagName = defaultTagPrefix + tagName.slice(2);
    let tagObj = findTagObject(value, tagName, schema.tags);
    if (!tagObj) {
        if (value && typeof value.toJSON === 'function') {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-call
            value = value.toJSON();
        }
        if (!value || typeof value !== 'object') {
            const node = new Scalar.Scalar(value);
            if (ref)
                ref.node = node;
            return node;
        }
        tagObj =
            value instanceof Map
                ? schema[identity.MAP]
                : Symbol.iterator in Object(value)
                    ? schema[identity.SEQ]
                    : schema[identity.MAP];
    }
    if (onTagObj) {
        onTagObj(tagObj);
        delete ctx.onTagObj;
    }
    const node = tagObj?.createNode
        ? tagObj.createNode(ctx.schema, value, ctx)
        : typeof tagObj?.nodeClass?.from === 'function'
            ? tagObj.nodeClass.from(ctx.schema, value, ctx)
            : new Scalar.Scalar(value);
    if (tagName)
        node.tag = tagName;
    else if (!tagObj.default)
        node.tag = tagObj.tag;
    if (ref)
        ref.node = node;
    return node;
}

exports.createNode = createNode;


/***/ }),

/***/ 7566:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var visit = __nccwpck_require__(8604);

const escapeChars = {
    '!': '%21',
    ',': '%2C',
    '[': '%5B',
    ']': '%5D',
    '{': '%7B',
    '}': '%7D'
};
const escapeTagName = (tn) => tn.replace(/[!,[\]{}]/g, ch => escapeChars[ch]);
class Directives {
    constructor(yaml, tags) {
        /**
         * The directives-end/doc-start marker `---`. If `null`, a marker may still be
         * included in the document's stringified representation.
         */
        this.docStart = null;
        /** The doc-end marker `...`.  */
        this.docEnd = false;
        this.yaml = Object.assign({}, Directives.defaultYaml, yaml);
        this.tags = Object.assign({}, Directives.defaultTags, tags);
    }
    clone() {
        const copy = new Directives(this.yaml, this.tags);
        copy.docStart = this.docStart;
        return copy;
    }
    /**
     * During parsing, get a Directives instance for the current document and
     * update the stream state according to the current version's spec.
     */
    atDocument() {
        const res = new Directives(this.yaml, this.tags);
        switch (this.yaml.version) {
            case '1.1':
                this.atNextDocument = true;
                break;
            case '1.2':
                this.atNextDocument = false;
                this.yaml = {
                    explicit: Directives.defaultYaml.explicit,
                    version: '1.2'
                };
                this.tags = Object.assign({}, Directives.defaultTags);
                break;
        }
        return res;
    }
    /**
     * @param onError - May be called even if the action was successful
     * @returns `true` on success
     */
    add(line, onError) {
        if (this.atNextDocument) {
            this.yaml = { explicit: Directives.defaultYaml.explicit, version: '1.1' };
            this.tags = Object.assign({}, Directives.defaultTags);
            this.atNextDocument = false;
        }
        const parts = line.trim().split(/[ \t]+/);
        const name = parts.shift();
        switch (name) {
            case '%TAG': {
                if (parts.length !== 2) {
                    onError(0, '%TAG directive should contain exactly two parts');
                    if (parts.length < 2)
                        return false;
                }
                const [handle, prefix] = parts;
                this.tags[handle] = prefix;
                return true;
            }
            case '%YAML': {
                this.yaml.explicit = true;
                if (parts.length !== 1) {
                    onError(0, '%YAML directive should contain exactly one part');
                    return false;
                }
                const [version] = parts;
                if (version === '1.1' || version === '1.2') {
                    this.yaml.version = version;
                    return true;
                }
                else {
                    const isValid = /^\d+\.\d+$/.test(version);
                    onError(6, `Unsupported YAML version ${version}`, isValid);
                    return false;
                }
            }
            default:
                onError(0, `Unknown directive ${name}`, true);
                return false;
        }
    }
    /**
     * Resolves a tag, matching handles to those defined in %TAG directives.
     *
     * @returns Resolved tag, which may also be the non-specific tag `'!'` or a
     *   `'!local'` tag, or `null` if unresolvable.
     */
    tagName(source, onError) {
        if (source === '!')
            return '!'; // non-specific tag
        if (source[0] !== '!') {
            onError(`Not a valid tag: ${source}`);
            return null;
        }
        if (source[1] === '<') {
            const verbatim = source.slice(2, -1);
            if (verbatim === '!' || verbatim === '!!') {
                onError(`Verbatim tags aren't resolved, so ${source} is invalid.`);
                return null;
            }
            if (source[source.length - 1] !== '>')
                onError('Verbatim tags must end with a >');
            return verbatim;
        }
        const [, handle, suffix] = source.match(/^(.*!)([^!]*)$/s);
        if (!suffix)
            onError(`The ${source} tag has no suffix`);
        const prefix = this.tags[handle];
        if (prefix) {
            try {
                return prefix + decodeURIComponent(suffix);
            }
            catch (error) {
                onError(String(error));
                return null;
            }
        }
        if (handle === '!')
            return source; // local tag
        onError(`Could not resolve tag: ${source}`);
        return null;
    }
    /**
     * Given a fully resolved tag, returns its printable string form,
     * taking into account current tag prefixes and defaults.
     */
    tagString(tag) {
        for (const [handle, prefix] of Object.entries(this.tags)) {
            if (tag.startsWith(prefix))
                return handle + escapeTagName(tag.substring(prefix.length));
        }
        return tag[0] === '!' ? tag : `!<${tag}>`;
    }
    toString(doc) {
        const lines = this.yaml.explicit
            ? [`%YAML ${this.yaml.version || '1.2'}`]
            : [];
        const tagEntries = Object.entries(this.tags);
        let tagNames;
        if (doc && tagEntries.length > 0 && identity.isNode(doc.contents)) {
            const tags = {};
            visit.visit(doc.contents, (_key, node) => {
                if (identity.isNode(node) && node.tag)
                    tags[node.tag] = true;
            });
            tagNames = Object.keys(tags);
        }
        else
            tagNames = [];
        for (const [handle, prefix] of tagEntries) {
            if (handle === '!!' && prefix === 'tag:yaml.org,2002:')
                continue;
            if (!doc || tagNames.some(tn => tn.startsWith(prefix)))
                lines.push(`%TAG ${handle} ${prefix}`);
        }
        return lines.join('\n');
    }
}
Directives.defaultYaml = { explicit: false, version: '1.2' };
Directives.defaultTags = { '!!': 'tag:yaml.org,2002:' };

exports.Directives = Directives;


/***/ }),

/***/ 7816:
/***/ ((__unused_webpack_module, exports) => {



class YAMLError extends Error {
    constructor(name, pos, code, message) {
        super();
        this.name = name;
        this.code = code;
        this.message = message;
        this.pos = pos;
    }
}
class YAMLParseError extends YAMLError {
    constructor(pos, code, message) {
        super('YAMLParseError', pos, code, message);
    }
}
class YAMLWarning extends YAMLError {
    constructor(pos, code, message) {
        super('YAMLWarning', pos, code, message);
    }
}
const prettifyError = (src, lc) => (error) => {
    if (error.pos[0] === -1)
        return;
    error.linePos = error.pos.map(pos => lc.linePos(pos));
    const { line, col } = error.linePos[0];
    error.message += ` at line ${line}, column ${col}`;
    let ci = col - 1;
    let lineStr = src
        .substring(lc.lineStarts[line - 1], lc.lineStarts[line])
        .replace(/[\n\r]+$/, '');
    // Trim to max 80 chars, keeping col position near the middle
    if (ci >= 60 && lineStr.length > 80) {
        const trimStart = Math.min(ci - 39, lineStr.length - 79);
        lineStr = '…' + lineStr.substring(trimStart);
        ci -= trimStart - 1;
    }
    if (lineStr.length > 80)
        lineStr = lineStr.substring(0, 79) + '…';
    // Include previous line in context if pointing at line start
    if (line > 1 && /^ *$/.test(lineStr.substring(0, ci))) {
        // Regexp won't match if start is trimmed
        let prev = src.substring(lc.lineStarts[line - 2], lc.lineStarts[line - 1]);
        if (prev.length > 80)
            prev = prev.substring(0, 79) + '…\n';
        lineStr = prev + lineStr;
    }
    if (/[^ ]/.test(lineStr)) {
        let count = 1;
        const end = error.linePos[1];
        if (end?.line === line && end.col > col) {
            count = Math.max(1, Math.min(end.col - col, 80 - ci));
        }
        const pointer = ' '.repeat(ci) + '^'.repeat(count);
        error.message += `:\n\n${lineStr}\n${pointer}\n`;
    }
};

exports.YAMLError = YAMLError;
exports.YAMLParseError = YAMLParseError;
exports.YAMLWarning = YAMLWarning;
exports.prettifyError = prettifyError;


/***/ }),

/***/ 6159:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {

var __webpack_unused_export__;


var composer = __nccwpck_require__(1520);
var Document = __nccwpck_require__(2893);
var Schema = __nccwpck_require__(6800);
var errors = __nccwpck_require__(7816);
var Alias = __nccwpck_require__(5329);
var identity = __nccwpck_require__(695);
var Pair = __nccwpck_require__(5325);
var Scalar = __nccwpck_require__(7653);
var YAMLMap = __nccwpck_require__(246);
var YAMLSeq = __nccwpck_require__(6367);
var cst = __nccwpck_require__(8901);
var lexer = __nccwpck_require__(4697);
var lineCounter = __nccwpck_require__(7588);
var parser = __nccwpck_require__(6352);
var publicApi = __nccwpck_require__(9839);
var visit = __nccwpck_require__(8604);



__webpack_unused_export__ = composer.Composer;
__webpack_unused_export__ = Document.Document;
__webpack_unused_export__ = Schema.Schema;
__webpack_unused_export__ = errors.YAMLError;
__webpack_unused_export__ = errors.YAMLParseError;
__webpack_unused_export__ = errors.YAMLWarning;
__webpack_unused_export__ = Alias.Alias;
__webpack_unused_export__ = identity.isAlias;
__webpack_unused_export__ = identity.isCollection;
__webpack_unused_export__ = identity.isDocument;
exports.jh = identity.isMap;
exports.Ll = identity.isNode;
__webpack_unused_export__ = identity.isPair;
exports.jn = identity.isScalar;
__webpack_unused_export__ = identity.isSeq;
__webpack_unused_export__ = Pair.Pair;
__webpack_unused_export__ = Scalar.Scalar;
__webpack_unused_export__ = YAMLMap.YAMLMap;
__webpack_unused_export__ = YAMLSeq.YAMLSeq;
__webpack_unused_export__ = cst;
__webpack_unused_export__ = lexer.Lexer;
exports.HN = lineCounter.LineCounter;
exports.iX = parser.Parser;
exports.qg = publicApi.parse;
__webpack_unused_export__ = publicApi.parseAllDocuments;
exports.Tp = publicApi.parseDocument;
__webpack_unused_export__ = publicApi.stringify;
__webpack_unused_export__ = visit.visit;
__webpack_unused_export__ = visit.visitAsync;


/***/ }),

/***/ 8689:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var node_process = __nccwpck_require__(932);

function debug(logLevel, ...messages) {
    if (logLevel === 'debug')
        console.log(...messages);
}
function warn(logLevel, warning) {
    if (logLevel === 'debug' || logLevel === 'warn') {
        if (typeof node_process.emitWarning === 'function')
            node_process.emitWarning(warning);
        else
            console.warn(warning);
    }
}

exports.debug = debug;
exports.warn = warn;


/***/ }),

/***/ 5329:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var anchors = __nccwpck_require__(7756);
var visit = __nccwpck_require__(8604);
var identity = __nccwpck_require__(695);
var Node = __nccwpck_require__(2993);
var toJS = __nccwpck_require__(3339);

class Alias extends Node.NodeBase {
    constructor(source) {
        super(identity.ALIAS);
        this.source = source;
        Object.defineProperty(this, 'tag', {
            set() {
                throw new Error('Alias nodes cannot have tags');
            }
        });
    }
    /**
     * Resolve the value of this alias within `doc`, finding the last
     * instance of the `source` anchor before this node.
     */
    resolve(doc, ctx) {
        let nodes;
        if (ctx?.aliasResolveCache) {
            nodes = ctx.aliasResolveCache;
        }
        else {
            nodes = [];
            visit.visit(doc, {
                Node: (_key, node) => {
                    if (identity.isAlias(node) || identity.hasAnchor(node))
                        nodes.push(node);
                }
            });
            if (ctx)
                ctx.aliasResolveCache = nodes;
        }
        let found = undefined;
        for (const node of nodes) {
            if (node === this)
                break;
            if (node.anchor === this.source)
                found = node;
        }
        return found;
    }
    toJSON(_arg, ctx) {
        if (!ctx)
            return { source: this.source };
        const { anchors, doc, maxAliasCount } = ctx;
        const source = this.resolve(doc, ctx);
        if (!source) {
            const msg = `Unresolved alias (the anchor must be set before the alias): ${this.source}`;
            throw new ReferenceError(msg);
        }
        let data = anchors.get(source);
        if (!data) {
            // Resolve anchors for Node.prototype.toJS()
            toJS.toJS(source, null, ctx);
            data = anchors.get(source);
        }
        /* istanbul ignore if */
        if (data?.res === undefined) {
            const msg = 'This should not happen: Alias anchor was not resolved?';
            throw new ReferenceError(msg);
        }
        if (maxAliasCount >= 0) {
            data.count += 1;
            if (data.aliasCount === 0)
                data.aliasCount = getAliasCount(doc, source, anchors);
            if (data.count * data.aliasCount > maxAliasCount) {
                const msg = 'Excessive alias count indicates a resource exhaustion attack';
                throw new ReferenceError(msg);
            }
        }
        return data.res;
    }
    toString(ctx, _onComment, _onChompKeep) {
        const src = `*${this.source}`;
        if (ctx) {
            anchors.anchorIsValid(this.source);
            if (ctx.options.verifyAliasOrder && !ctx.anchors.has(this.source)) {
                const msg = `Unresolved alias (the anchor must be set before the alias): ${this.source}`;
                throw new Error(msg);
            }
            if (ctx.implicitKey)
                return `${src} `;
        }
        return src;
    }
}
function getAliasCount(doc, node, anchors) {
    if (identity.isAlias(node)) {
        const source = node.resolve(doc);
        const anchor = anchors && source && anchors.get(source);
        return anchor ? anchor.count * anchor.aliasCount : 0;
    }
    else if (identity.isCollection(node)) {
        let count = 0;
        for (const item of node.items) {
            const c = getAliasCount(doc, item, anchors);
            if (c > count)
                count = c;
        }
        return count;
    }
    else if (identity.isPair(node)) {
        const kc = getAliasCount(doc, node.key, anchors);
        const vc = getAliasCount(doc, node.value, anchors);
        return Math.max(kc, vc);
    }
    return 1;
}

exports.Alias = Alias;


/***/ }),

/***/ 7509:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var createNode = __nccwpck_require__(8964);
var identity = __nccwpck_require__(695);
var Node = __nccwpck_require__(2993);

function collectionFromPath(schema, path, value) {
    let v = value;
    for (let i = path.length - 1; i >= 0; --i) {
        const k = path[i];
        if (typeof k === 'number' && Number.isInteger(k) && k >= 0) {
            const a = [];
            a[k] = v;
            v = a;
        }
        else {
            v = new Map([[k, v]]);
        }
    }
    return createNode.createNode(v, undefined, {
        aliasDuplicateObjects: false,
        keepUndefined: false,
        onAnchor: () => {
            throw new Error('This should not happen, please report a bug.');
        },
        schema,
        sourceObjects: new Map()
    });
}
// Type guard is intentionally a little wrong so as to be more useful,
// as it does not cover untypable empty non-string iterables (e.g. []).
const isEmptyPath = (path) => path == null ||
    (typeof path === 'object' && !!path[Symbol.iterator]().next().done);
class Collection extends Node.NodeBase {
    constructor(type, schema) {
        super(type);
        Object.defineProperty(this, 'schema', {
            value: schema,
            configurable: true,
            enumerable: false,
            writable: true
        });
    }
    /**
     * Create a copy of this collection.
     *
     * @param schema - If defined, overwrites the original's schema
     */
    clone(schema) {
        const copy = Object.create(Object.getPrototypeOf(this), Object.getOwnPropertyDescriptors(this));
        if (schema)
            copy.schema = schema;
        copy.items = copy.items.map(it => identity.isNode(it) || identity.isPair(it) ? it.clone(schema) : it);
        if (this.range)
            copy.range = this.range.slice();
        return copy;
    }
    /**
     * Adds a value to the collection. For `!!map` and `!!omap` the value must
     * be a Pair instance or a `{ key, value }` object, which may not have a key
     * that already exists in the map.
     */
    addIn(path, value) {
        if (isEmptyPath(path))
            this.add(value);
        else {
            const [key, ...rest] = path;
            const node = this.get(key, true);
            if (identity.isCollection(node))
                node.addIn(rest, value);
            else if (node === undefined && this.schema)
                this.set(key, collectionFromPath(this.schema, rest, value));
            else
                throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
        }
    }
    /**
     * Removes a value from the collection.
     * @returns `true` if the item was found and removed.
     */
    deleteIn(path) {
        const [key, ...rest] = path;
        if (rest.length === 0)
            return this.delete(key);
        const node = this.get(key, true);
        if (identity.isCollection(node))
            return node.deleteIn(rest);
        else
            throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
    }
    /**
     * Returns item at `key`, or `undefined` if not found. By default unwraps
     * scalar values from their surrounding node; to disable set `keepScalar` to
     * `true` (collections are always returned intact).
     */
    getIn(path, keepScalar) {
        const [key, ...rest] = path;
        const node = this.get(key, true);
        if (rest.length === 0)
            return !keepScalar && identity.isScalar(node) ? node.value : node;
        else
            return identity.isCollection(node) ? node.getIn(rest, keepScalar) : undefined;
    }
    hasAllNullValues(allowScalar) {
        return this.items.every(node => {
            if (!identity.isPair(node))
                return false;
            const n = node.value;
            return (n == null ||
                (allowScalar &&
                    identity.isScalar(n) &&
                    n.value == null &&
                    !n.commentBefore &&
                    !n.comment &&
                    !n.tag));
        });
    }
    /**
     * Checks if the collection includes a value with the key `key`.
     */
    hasIn(path) {
        const [key, ...rest] = path;
        if (rest.length === 0)
            return this.has(key);
        const node = this.get(key, true);
        return identity.isCollection(node) ? node.hasIn(rest) : false;
    }
    /**
     * Sets a value in this collection. For `!!set`, `value` needs to be a
     * boolean to add/remove the item from the set.
     */
    setIn(path, value) {
        const [key, ...rest] = path;
        if (rest.length === 0) {
            this.set(key, value);
        }
        else {
            const node = this.get(key, true);
            if (identity.isCollection(node))
                node.setIn(rest, value);
            else if (node === undefined && this.schema)
                this.set(key, collectionFromPath(this.schema, rest, value));
            else
                throw new Error(`Expected YAML collection at ${key}. Remaining path: ${rest}`);
        }
    }
}

exports.Collection = Collection;
exports.collectionFromPath = collectionFromPath;
exports.isEmptyPath = isEmptyPath;


/***/ }),

/***/ 2993:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var applyReviver = __nccwpck_require__(1213);
var identity = __nccwpck_require__(695);
var toJS = __nccwpck_require__(3339);

class NodeBase {
    constructor(type) {
        Object.defineProperty(this, identity.NODE_TYPE, { value: type });
    }
    /** Create a copy of this node.  */
    clone() {
        const copy = Object.create(Object.getPrototypeOf(this), Object.getOwnPropertyDescriptors(this));
        if (this.range)
            copy.range = this.range.slice();
        return copy;
    }
    /** A plain JavaScript representation of this node. */
    toJS(doc, { mapAsMap, maxAliasCount, onAnchor, reviver } = {}) {
        if (!identity.isDocument(doc))
            throw new TypeError('A document argument is required');
        const ctx = {
            anchors: new Map(),
            doc,
            keep: true,
            mapAsMap: mapAsMap === true,
            mapKeyWarned: false,
            maxAliasCount: typeof maxAliasCount === 'number' ? maxAliasCount : 100
        };
        const res = toJS.toJS(this, '', ctx);
        if (typeof onAnchor === 'function')
            for (const { count, res } of ctx.anchors.values())
                onAnchor(res, count);
        return typeof reviver === 'function'
            ? applyReviver.applyReviver(reviver, { '': res }, '', res)
            : res;
    }
}

exports.NodeBase = NodeBase;


/***/ }),

/***/ 5325:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var createNode = __nccwpck_require__(8964);
var stringifyPair = __nccwpck_require__(6708);
var addPairToJSMap = __nccwpck_require__(4496);
var identity = __nccwpck_require__(695);

function createPair(key, value, ctx) {
    const k = createNode.createNode(key, undefined, ctx);
    const v = createNode.createNode(value, undefined, ctx);
    return new Pair(k, v);
}
class Pair {
    constructor(key, value = null) {
        Object.defineProperty(this, identity.NODE_TYPE, { value: identity.PAIR });
        this.key = key;
        this.value = value;
    }
    clone(schema) {
        let { key, value } = this;
        if (identity.isNode(key))
            key = key.clone(schema);
        if (identity.isNode(value))
            value = value.clone(schema);
        return new Pair(key, value);
    }
    toJSON(_, ctx) {
        const pair = ctx?.mapAsMap ? new Map() : {};
        return addPairToJSMap.addPairToJSMap(ctx, pair, this);
    }
    toString(ctx, onComment, onChompKeep) {
        return ctx?.doc
            ? stringifyPair.stringifyPair(this, ctx, onComment, onChompKeep)
            : JSON.stringify(this);
    }
}

exports.Pair = Pair;
exports.createPair = createPair;


/***/ }),

/***/ 7653:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var Node = __nccwpck_require__(2993);
var toJS = __nccwpck_require__(3339);

const isScalarValue = (value) => !value || (typeof value !== 'function' && typeof value !== 'object');
class Scalar extends Node.NodeBase {
    constructor(value) {
        super(identity.SCALAR);
        this.value = value;
    }
    toJSON(arg, ctx) {
        return ctx?.keep ? this.value : toJS.toJS(this.value, arg, ctx);
    }
    toString() {
        return String(this.value);
    }
}
Scalar.BLOCK_FOLDED = 'BLOCK_FOLDED';
Scalar.BLOCK_LITERAL = 'BLOCK_LITERAL';
Scalar.PLAIN = 'PLAIN';
Scalar.QUOTE_DOUBLE = 'QUOTE_DOUBLE';
Scalar.QUOTE_SINGLE = 'QUOTE_SINGLE';

exports.Scalar = Scalar;
exports.isScalarValue = isScalarValue;


/***/ }),

/***/ 246:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var stringifyCollection = __nccwpck_require__(1116);
var addPairToJSMap = __nccwpck_require__(4496);
var Collection = __nccwpck_require__(7509);
var identity = __nccwpck_require__(695);
var Pair = __nccwpck_require__(5325);
var Scalar = __nccwpck_require__(7653);

function findPair(items, key) {
    const k = identity.isScalar(key) ? key.value : key;
    for (const it of items) {
        if (identity.isPair(it)) {
            if (it.key === key || it.key === k)
                return it;
            if (identity.isScalar(it.key) && it.key.value === k)
                return it;
        }
    }
    return undefined;
}
class YAMLMap extends Collection.Collection {
    static get tagName() {
        return 'tag:yaml.org,2002:map';
    }
    constructor(schema) {
        super(identity.MAP, schema);
        this.items = [];
    }
    /**
     * A generic collection parsing method that can be extended
     * to other node classes that inherit from YAMLMap
     */
    static from(schema, obj, ctx) {
        const { keepUndefined, replacer } = ctx;
        const map = new this(schema);
        const add = (key, value) => {
            if (typeof replacer === 'function')
                value = replacer.call(obj, key, value);
            else if (Array.isArray(replacer) && !replacer.includes(key))
                return;
            if (value !== undefined || keepUndefined)
                map.items.push(Pair.createPair(key, value, ctx));
        };
        if (obj instanceof Map) {
            for (const [key, value] of obj)
                add(key, value);
        }
        else if (obj && typeof obj === 'object') {
            for (const key of Object.keys(obj))
                add(key, obj[key]);
        }
        if (typeof schema.sortMapEntries === 'function') {
            map.items.sort(schema.sortMapEntries);
        }
        return map;
    }
    /**
     * Adds a value to the collection.
     *
     * @param overwrite - If not set `true`, using a key that is already in the
     *   collection will throw. Otherwise, overwrites the previous value.
     */
    add(pair, overwrite) {
        let _pair;
        if (identity.isPair(pair))
            _pair = pair;
        else if (!pair || typeof pair !== 'object' || !('key' in pair)) {
            // In TypeScript, this never happens.
            _pair = new Pair.Pair(pair, pair?.value);
        }
        else
            _pair = new Pair.Pair(pair.key, pair.value);
        const prev = findPair(this.items, _pair.key);
        const sortEntries = this.schema?.sortMapEntries;
        if (prev) {
            if (!overwrite)
                throw new Error(`Key ${_pair.key} already set`);
            // For scalars, keep the old node & its comments and anchors
            if (identity.isScalar(prev.value) && Scalar.isScalarValue(_pair.value))
                prev.value.value = _pair.value;
            else
                prev.value = _pair.value;
        }
        else if (sortEntries) {
            const i = this.items.findIndex(item => sortEntries(_pair, item) < 0);
            if (i === -1)
                this.items.push(_pair);
            else
                this.items.splice(i, 0, _pair);
        }
        else {
            this.items.push(_pair);
        }
    }
    delete(key) {
        const it = findPair(this.items, key);
        if (!it)
            return false;
        const del = this.items.splice(this.items.indexOf(it), 1);
        return del.length > 0;
    }
    get(key, keepScalar) {
        const it = findPair(this.items, key);
        const node = it?.value;
        return (!keepScalar && identity.isScalar(node) ? node.value : node) ?? undefined;
    }
    has(key) {
        return !!findPair(this.items, key);
    }
    set(key, value) {
        this.add(new Pair.Pair(key, value), true);
    }
    /**
     * @param ctx - Conversion context, originally set in Document#toJS()
     * @param {Class} Type - If set, forces the returned collection type
     * @returns Instance of Type, Map, or Object
     */
    toJSON(_, ctx, Type) {
        const map = Type ? new Type() : ctx?.mapAsMap ? new Map() : {};
        if (ctx?.onCreate)
            ctx.onCreate(map);
        for (const item of this.items)
            addPairToJSMap.addPairToJSMap(ctx, map, item);
        return map;
    }
    toString(ctx, onComment, onChompKeep) {
        if (!ctx)
            return JSON.stringify(this);
        for (const item of this.items) {
            if (!identity.isPair(item))
                throw new Error(`Map items must all be pairs; found ${JSON.stringify(item)} instead`);
        }
        if (!ctx.allNullValues && this.hasAllNullValues(false))
            ctx = Object.assign({}, ctx, { allNullValues: true });
        return stringifyCollection.stringifyCollection(this, ctx, {
            blockItemPrefix: '',
            flowChars: { start: '{', end: '}' },
            itemIndent: ctx.indent || '',
            onChompKeep,
            onComment
        });
    }
}

exports.YAMLMap = YAMLMap;
exports.findPair = findPair;


/***/ }),

/***/ 6367:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var createNode = __nccwpck_require__(8964);
var stringifyCollection = __nccwpck_require__(1116);
var Collection = __nccwpck_require__(7509);
var identity = __nccwpck_require__(695);
var Scalar = __nccwpck_require__(7653);
var toJS = __nccwpck_require__(3339);

class YAMLSeq extends Collection.Collection {
    static get tagName() {
        return 'tag:yaml.org,2002:seq';
    }
    constructor(schema) {
        super(identity.SEQ, schema);
        this.items = [];
    }
    add(value) {
        this.items.push(value);
    }
    /**
     * Removes a value from the collection.
     *
     * `key` must contain a representation of an integer for this to succeed.
     * It may be wrapped in a `Scalar`.
     *
     * @returns `true` if the item was found and removed.
     */
    delete(key) {
        const idx = asItemIndex(key);
        if (typeof idx !== 'number')
            return false;
        const del = this.items.splice(idx, 1);
        return del.length > 0;
    }
    get(key, keepScalar) {
        const idx = asItemIndex(key);
        if (typeof idx !== 'number')
            return undefined;
        const it = this.items[idx];
        return !keepScalar && identity.isScalar(it) ? it.value : it;
    }
    /**
     * Checks if the collection includes a value with the key `key`.
     *
     * `key` must contain a representation of an integer for this to succeed.
     * It may be wrapped in a `Scalar`.
     */
    has(key) {
        const idx = asItemIndex(key);
        return typeof idx === 'number' && idx < this.items.length;
    }
    /**
     * Sets a value in this collection. For `!!set`, `value` needs to be a
     * boolean to add/remove the item from the set.
     *
     * If `key` does not contain a representation of an integer, this will throw.
     * It may be wrapped in a `Scalar`.
     */
    set(key, value) {
        const idx = asItemIndex(key);
        if (typeof idx !== 'number')
            throw new Error(`Expected a valid index, not ${key}.`);
        const prev = this.items[idx];
        if (identity.isScalar(prev) && Scalar.isScalarValue(value))
            prev.value = value;
        else
            this.items[idx] = value;
    }
    toJSON(_, ctx) {
        const seq = [];
        if (ctx?.onCreate)
            ctx.onCreate(seq);
        let i = 0;
        for (const item of this.items)
            seq.push(toJS.toJS(item, String(i++), ctx));
        return seq;
    }
    toString(ctx, onComment, onChompKeep) {
        if (!ctx)
            return JSON.stringify(this);
        return stringifyCollection.stringifyCollection(this, ctx, {
            blockItemPrefix: '- ',
            flowChars: { start: '[', end: ']' },
            itemIndent: (ctx.indent || '') + '  ',
            onChompKeep,
            onComment
        });
    }
    static from(schema, obj, ctx) {
        const { replacer } = ctx;
        const seq = new this(schema);
        if (obj && Symbol.iterator in Object(obj)) {
            let i = 0;
            for (let it of obj) {
                if (typeof replacer === 'function') {
                    const key = obj instanceof Set ? it : String(i++);
                    it = replacer.call(obj, key, it);
                }
                seq.items.push(createNode.createNode(it, undefined, ctx));
            }
        }
        return seq;
    }
}
function asItemIndex(key) {
    let idx = identity.isScalar(key) ? key.value : key;
    if (idx && typeof idx === 'string')
        idx = Number(idx);
    return typeof idx === 'number' && Number.isInteger(idx) && idx >= 0
        ? idx
        : null;
}

exports.YAMLSeq = YAMLSeq;


/***/ }),

/***/ 4496:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var log = __nccwpck_require__(8689);
var merge = __nccwpck_require__(2788);
var stringify = __nccwpck_require__(1108);
var identity = __nccwpck_require__(695);
var toJS = __nccwpck_require__(3339);

function addPairToJSMap(ctx, map, { key, value }) {
    if (identity.isNode(key) && key.addToJSMap)
        key.addToJSMap(ctx, map, value);
    // TODO: Should drop this special case for bare << handling
    else if (merge.isMergeKey(ctx, key))
        merge.addMergeToJSMap(ctx, map, value);
    else {
        const jsKey = toJS.toJS(key, '', ctx);
        if (map instanceof Map) {
            map.set(jsKey, toJS.toJS(value, jsKey, ctx));
        }
        else if (map instanceof Set) {
            map.add(jsKey);
        }
        else {
            const stringKey = stringifyKey(key, jsKey, ctx);
            const jsValue = toJS.toJS(value, stringKey, ctx);
            if (stringKey in map)
                Object.defineProperty(map, stringKey, {
                    value: jsValue,
                    writable: true,
                    enumerable: true,
                    configurable: true
                });
            else
                map[stringKey] = jsValue;
        }
    }
    return map;
}
function stringifyKey(key, jsKey, ctx) {
    if (jsKey === null)
        return '';
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    if (typeof jsKey !== 'object')
        return String(jsKey);
    if (identity.isNode(key) && ctx?.doc) {
        const strCtx = stringify.createStringifyContext(ctx.doc, {});
        strCtx.anchors = new Set();
        for (const node of ctx.anchors.keys())
            strCtx.anchors.add(node.anchor);
        strCtx.inFlow = true;
        strCtx.inStringifyKey = true;
        const strKey = key.toString(strCtx);
        if (!ctx.mapKeyWarned) {
            let jsonStr = JSON.stringify(strKey);
            if (jsonStr.length > 40)
                jsonStr = jsonStr.substring(0, 36) + '..."';
            log.warn(ctx.doc.options.logLevel, `Keys with collection values will be stringified due to JS Object restrictions: ${jsonStr}. Set mapAsMap: true to use object keys.`);
            ctx.mapKeyWarned = true;
        }
        return strKey;
    }
    return JSON.stringify(jsKey);
}

exports.addPairToJSMap = addPairToJSMap;


/***/ }),

/***/ 695:
/***/ ((__unused_webpack_module, exports) => {



const ALIAS = Symbol.for('yaml.alias');
const DOC = Symbol.for('yaml.document');
const MAP = Symbol.for('yaml.map');
const PAIR = Symbol.for('yaml.pair');
const SCALAR = Symbol.for('yaml.scalar');
const SEQ = Symbol.for('yaml.seq');
const NODE_TYPE = Symbol.for('yaml.node.type');
const isAlias = (node) => !!node && typeof node === 'object' && node[NODE_TYPE] === ALIAS;
const isDocument = (node) => !!node && typeof node === 'object' && node[NODE_TYPE] === DOC;
const isMap = (node) => !!node && typeof node === 'object' && node[NODE_TYPE] === MAP;
const isPair = (node) => !!node && typeof node === 'object' && node[NODE_TYPE] === PAIR;
const isScalar = (node) => !!node && typeof node === 'object' && node[NODE_TYPE] === SCALAR;
const isSeq = (node) => !!node && typeof node === 'object' && node[NODE_TYPE] === SEQ;
function isCollection(node) {
    if (node && typeof node === 'object')
        switch (node[NODE_TYPE]) {
            case MAP:
            case SEQ:
                return true;
        }
    return false;
}
function isNode(node) {
    if (node && typeof node === 'object')
        switch (node[NODE_TYPE]) {
            case ALIAS:
            case MAP:
            case SCALAR:
            case SEQ:
                return true;
        }
    return false;
}
const hasAnchor = (node) => (isScalar(node) || isCollection(node)) && !!node.anchor;

exports.ALIAS = ALIAS;
exports.DOC = DOC;
exports.MAP = MAP;
exports.NODE_TYPE = NODE_TYPE;
exports.PAIR = PAIR;
exports.SCALAR = SCALAR;
exports.SEQ = SEQ;
exports.hasAnchor = hasAnchor;
exports.isAlias = isAlias;
exports.isCollection = isCollection;
exports.isDocument = isDocument;
exports.isMap = isMap;
exports.isNode = isNode;
exports.isPair = isPair;
exports.isScalar = isScalar;
exports.isSeq = isSeq;


/***/ }),

/***/ 3339:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);

/**
 * Recursively convert any node or its contents to native JavaScript
 *
 * @param value - The input value
 * @param arg - If `value` defines a `toJSON()` method, use this
 *   as its first argument
 * @param ctx - Conversion context, originally set in Document#toJS(). If
 *   `{ keep: true }` is not set, output should be suitable for JSON
 *   stringification.
 */
function toJS(value, arg, ctx) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    if (Array.isArray(value))
        return value.map((v, i) => toJS(v, String(i), ctx));
    if (value && typeof value.toJSON === 'function') {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call
        if (!ctx || !identity.hasAnchor(value))
            return value.toJSON(arg, ctx);
        const data = { aliasCount: 0, count: 1, res: undefined };
        ctx.anchors.set(value, data);
        ctx.onCreate = res => {
            data.res = res;
            delete ctx.onCreate;
        };
        const res = value.toJSON(arg, ctx);
        if (ctx.onCreate)
            ctx.onCreate(res);
        return res;
    }
    if (typeof value === 'bigint' && !ctx?.keep)
        return Number(value);
    return value;
}

exports.toJS = toJS;


/***/ }),

/***/ 2462:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var resolveBlockScalar = __nccwpck_require__(7057);
var resolveFlowScalar = __nccwpck_require__(1834);
var errors = __nccwpck_require__(7816);
var stringifyString = __nccwpck_require__(5597);

function resolveAsScalar(token, strict = true, onError) {
    if (token) {
        const _onError = (pos, code, message) => {
            const offset = typeof pos === 'number' ? pos : Array.isArray(pos) ? pos[0] : pos.offset;
            if (onError)
                onError(offset, code, message);
            else
                throw new errors.YAMLParseError([offset, offset + 1], code, message);
        };
        switch (token.type) {
            case 'scalar':
            case 'single-quoted-scalar':
            case 'double-quoted-scalar':
                return resolveFlowScalar.resolveFlowScalar(token, strict, _onError);
            case 'block-scalar':
                return resolveBlockScalar.resolveBlockScalar({ options: { strict } }, token, _onError);
        }
    }
    return null;
}
/**
 * Create a new scalar token with `value`
 *
 * Values that represent an actual string but may be parsed as a different type should use a `type` other than `'PLAIN'`,
 * as this function does not support any schema operations and won't check for such conflicts.
 *
 * @param value The string representation of the value, which will have its content properly indented.
 * @param context.end Comments and whitespace after the end of the value, or after the block scalar header. If undefined, a newline will be added.
 * @param context.implicitKey Being within an implicit key may affect the resolved type of the token's value.
 * @param context.indent The indent level of the token.
 * @param context.inFlow Is this scalar within a flow collection? This may affect the resolved type of the token's value.
 * @param context.offset The offset position of the token.
 * @param context.type The preferred type of the scalar token. If undefined, the previous type of the `token` will be used, defaulting to `'PLAIN'`.
 */
function createScalarToken(value, context) {
    const { implicitKey = false, indent, inFlow = false, offset = -1, type = 'PLAIN' } = context;
    const source = stringifyString.stringifyString({ type, value }, {
        implicitKey,
        indent: indent > 0 ? ' '.repeat(indent) : '',
        inFlow,
        options: { blockQuote: true, lineWidth: -1 }
    });
    const end = context.end ?? [
        { type: 'newline', offset: -1, indent, source: '\n' }
    ];
    switch (source[0]) {
        case '|':
        case '>': {
            const he = source.indexOf('\n');
            const head = source.substring(0, he);
            const body = source.substring(he + 1) + '\n';
            const props = [
                { type: 'block-scalar-header', offset, indent, source: head }
            ];
            if (!addEndtoBlockProps(props, end))
                props.push({ type: 'newline', offset: -1, indent, source: '\n' });
            return { type: 'block-scalar', offset, indent, props, source: body };
        }
        case '"':
            return { type: 'double-quoted-scalar', offset, indent, source, end };
        case "'":
            return { type: 'single-quoted-scalar', offset, indent, source, end };
        default:
            return { type: 'scalar', offset, indent, source, end };
    }
}
/**
 * Set the value of `token` to the given string `value`, overwriting any previous contents and type that it may have.
 *
 * Best efforts are made to retain any comments previously associated with the `token`,
 * though all contents within a collection's `items` will be overwritten.
 *
 * Values that represent an actual string but may be parsed as a different type should use a `type` other than `'PLAIN'`,
 * as this function does not support any schema operations and won't check for such conflicts.
 *
 * @param token Any token. If it does not include an `indent` value, the value will be stringified as if it were an implicit key.
 * @param value The string representation of the value, which will have its content properly indented.
 * @param context.afterKey In most cases, values after a key should have an additional level of indentation.
 * @param context.implicitKey Being within an implicit key may affect the resolved type of the token's value.
 * @param context.inFlow Being within a flow collection may affect the resolved type of the token's value.
 * @param context.type The preferred type of the scalar token. If undefined, the previous type of the `token` will be used, defaulting to `'PLAIN'`.
 */
function setScalarValue(token, value, context = {}) {
    let { afterKey = false, implicitKey = false, inFlow = false, type } = context;
    let indent = 'indent' in token ? token.indent : null;
    if (afterKey && typeof indent === 'number')
        indent += 2;
    if (!type)
        switch (token.type) {
            case 'single-quoted-scalar':
                type = 'QUOTE_SINGLE';
                break;
            case 'double-quoted-scalar':
                type = 'QUOTE_DOUBLE';
                break;
            case 'block-scalar': {
                const header = token.props[0];
                if (header.type !== 'block-scalar-header')
                    throw new Error('Invalid block scalar header');
                type = header.source[0] === '>' ? 'BLOCK_FOLDED' : 'BLOCK_LITERAL';
                break;
            }
            default:
                type = 'PLAIN';
        }
    const source = stringifyString.stringifyString({ type, value }, {
        implicitKey: implicitKey || indent === null,
        indent: indent !== null && indent > 0 ? ' '.repeat(indent) : '',
        inFlow,
        options: { blockQuote: true, lineWidth: -1 }
    });
    switch (source[0]) {
        case '|':
        case '>':
            setBlockScalarValue(token, source);
            break;
        case '"':
            setFlowScalarValue(token, source, 'double-quoted-scalar');
            break;
        case "'":
            setFlowScalarValue(token, source, 'single-quoted-scalar');
            break;
        default:
            setFlowScalarValue(token, source, 'scalar');
    }
}
function setBlockScalarValue(token, source) {
    const he = source.indexOf('\n');
    const head = source.substring(0, he);
    const body = source.substring(he + 1) + '\n';
    if (token.type === 'block-scalar') {
        const header = token.props[0];
        if (header.type !== 'block-scalar-header')
            throw new Error('Invalid block scalar header');
        header.source = head;
        token.source = body;
    }
    else {
        const { offset } = token;
        const indent = 'indent' in token ? token.indent : -1;
        const props = [
            { type: 'block-scalar-header', offset, indent, source: head }
        ];
        if (!addEndtoBlockProps(props, 'end' in token ? token.end : undefined))
            props.push({ type: 'newline', offset: -1, indent, source: '\n' });
        for (const key of Object.keys(token))
            if (key !== 'type' && key !== 'offset')
                delete token[key];
        Object.assign(token, { type: 'block-scalar', indent, props, source: body });
    }
}
/** @returns `true` if last token is a newline */
function addEndtoBlockProps(props, end) {
    if (end)
        for (const st of end)
            switch (st.type) {
                case 'space':
                case 'comment':
                    props.push(st);
                    break;
                case 'newline':
                    props.push(st);
                    return true;
            }
    return false;
}
function setFlowScalarValue(token, source, type) {
    switch (token.type) {
        case 'scalar':
        case 'double-quoted-scalar':
        case 'single-quoted-scalar':
            token.type = type;
            token.source = source;
            break;
        case 'block-scalar': {
            const end = token.props.slice(1);
            let oa = source.length;
            if (token.props[0].type === 'block-scalar-header')
                oa -= token.props[0].source.length;
            for (const tok of end)
                tok.offset += oa;
            delete token.props;
            Object.assign(token, { type, source, end });
            break;
        }
        case 'block-map':
        case 'block-seq': {
            const offset = token.offset + source.length;
            const nl = { type: 'newline', offset, indent: token.indent, source: '\n' };
            delete token.items;
            Object.assign(token, { type, source, end: [nl] });
            break;
        }
        default: {
            const indent = 'indent' in token ? token.indent : -1;
            const end = 'end' in token && Array.isArray(token.end)
                ? token.end.filter(st => st.type === 'space' ||
                    st.type === 'comment' ||
                    st.type === 'newline')
                : [];
            for (const key of Object.keys(token))
                if (key !== 'type' && key !== 'offset')
                    delete token[key];
            Object.assign(token, { type, indent, source, end });
        }
    }
}

exports.createScalarToken = createScalarToken;
exports.resolveAsScalar = resolveAsScalar;
exports.setScalarValue = setScalarValue;


/***/ }),

/***/ 1429:
/***/ ((__unused_webpack_module, exports) => {



/**
 * Stringify a CST document, token, or collection item
 *
 * Fair warning: This applies no validation whatsoever, and
 * simply concatenates the sources in their logical order.
 */
const stringify = (cst) => 'type' in cst ? stringifyToken(cst) : stringifyItem(cst);
function stringifyToken(token) {
    switch (token.type) {
        case 'block-scalar': {
            let res = '';
            for (const tok of token.props)
                res += stringifyToken(tok);
            return res + token.source;
        }
        case 'block-map':
        case 'block-seq': {
            let res = '';
            for (const item of token.items)
                res += stringifyItem(item);
            return res;
        }
        case 'flow-collection': {
            let res = token.start.source;
            for (const item of token.items)
                res += stringifyItem(item);
            for (const st of token.end)
                res += st.source;
            return res;
        }
        case 'document': {
            let res = stringifyItem(token);
            if (token.end)
                for (const st of token.end)
                    res += st.source;
            return res;
        }
        default: {
            let res = token.source;
            if ('end' in token && token.end)
                for (const st of token.end)
                    res += st.source;
            return res;
        }
    }
}
function stringifyItem({ start, key, sep, value }) {
    let res = '';
    for (const st of start)
        res += st.source;
    if (key)
        res += stringifyToken(key);
    if (sep)
        for (const st of sep)
            res += st.source;
    if (value)
        res += stringifyToken(value);
    return res;
}

exports.stringify = stringify;


/***/ }),

/***/ 7203:
/***/ ((__unused_webpack_module, exports) => {



const BREAK = Symbol('break visit');
const SKIP = Symbol('skip children');
const REMOVE = Symbol('remove item');
/**
 * Apply a visitor to a CST document or item.
 *
 * Walks through the tree (depth-first) starting from the root, calling a
 * `visitor` function with two arguments when entering each item:
 *   - `item`: The current item, which included the following members:
 *     - `start: SourceToken[]` – Source tokens before the key or value,
 *       possibly including its anchor or tag.
 *     - `key?: Token | null` – Set for pair values. May then be `null`, if
 *       the key before the `:` separator is empty.
 *     - `sep?: SourceToken[]` – Source tokens between the key and the value,
 *       which should include the `:` map value indicator if `value` is set.
 *     - `value?: Token` – The value of a sequence item, or of a map pair.
 *   - `path`: The steps from the root to the current node, as an array of
 *     `['key' | 'value', number]` tuples.
 *
 * The return value of the visitor may be used to control the traversal:
 *   - `undefined` (default): Do nothing and continue
 *   - `visit.SKIP`: Do not visit the children of this token, continue with
 *      next sibling
 *   - `visit.BREAK`: Terminate traversal completely
 *   - `visit.REMOVE`: Remove the current item, then continue with the next one
 *   - `number`: Set the index of the next step. This is useful especially if
 *     the index of the current token has changed.
 *   - `function`: Define the next visitor for this item. After the original
 *     visitor is called on item entry, next visitors are called after handling
 *     a non-empty `key` and when exiting the item.
 */
function visit(cst, visitor) {
    if ('type' in cst && cst.type === 'document')
        cst = { start: cst.start, value: cst.value };
    _visit(Object.freeze([]), cst, visitor);
}
// Without the `as symbol` casts, TS declares these in the `visit`
// namespace using `var`, but then complains about that because
// `unique symbol` must be `const`.
/** Terminate visit traversal completely */
visit.BREAK = BREAK;
/** Do not visit the children of the current item */
visit.SKIP = SKIP;
/** Remove the current item */
visit.REMOVE = REMOVE;
/** Find the item at `path` from `cst` as the root */
visit.itemAtPath = (cst, path) => {
    let item = cst;
    for (const [field, index] of path) {
        const tok = item?.[field];
        if (tok && 'items' in tok) {
            item = tok.items[index];
        }
        else
            return undefined;
    }
    return item;
};
/**
 * Get the immediate parent collection of the item at `path` from `cst` as the root.
 *
 * Throws an error if the collection is not found, which should never happen if the item itself exists.
 */
visit.parentCollection = (cst, path) => {
    const parent = visit.itemAtPath(cst, path.slice(0, -1));
    const field = path[path.length - 1][0];
    const coll = parent?.[field];
    if (coll && 'items' in coll)
        return coll;
    throw new Error('Parent collection not found');
};
function _visit(path, item, visitor) {
    let ctrl = visitor(item, path);
    if (typeof ctrl === 'symbol')
        return ctrl;
    for (const field of ['key', 'value']) {
        const token = item[field];
        if (token && 'items' in token) {
            for (let i = 0; i < token.items.length; ++i) {
                const ci = _visit(Object.freeze(path.concat([[field, i]])), token.items[i], visitor);
                if (typeof ci === 'number')
                    i = ci - 1;
                else if (ci === BREAK)
                    return BREAK;
                else if (ci === REMOVE) {
                    token.items.splice(i, 1);
                    i -= 1;
                }
            }
            if (typeof ctrl === 'function' && field === 'key')
                ctrl = ctrl(item, path);
        }
    }
    return typeof ctrl === 'function' ? ctrl(item, path) : ctrl;
}

exports.visit = visit;


/***/ }),

/***/ 8901:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var cstScalar = __nccwpck_require__(2462);
var cstStringify = __nccwpck_require__(1429);
var cstVisit = __nccwpck_require__(7203);

/** The byte order mark */
const BOM = '\u{FEFF}';
/** Start of doc-mode */
const DOCUMENT = '\x02'; // C0: Start of Text
/** Unexpected end of flow-mode */
const FLOW_END = '\x18'; // C0: Cancel
/** Next token is a scalar value */
const SCALAR = '\x1f'; // C0: Unit Separator
/** @returns `true` if `token` is a flow or block collection */
const isCollection = (token) => !!token && 'items' in token;
/** @returns `true` if `token` is a flow or block scalar; not an alias */
const isScalar = (token) => !!token &&
    (token.type === 'scalar' ||
        token.type === 'single-quoted-scalar' ||
        token.type === 'double-quoted-scalar' ||
        token.type === 'block-scalar');
/* istanbul ignore next */
/** Get a printable representation of a lexer token */
function prettyToken(token) {
    switch (token) {
        case BOM:
            return '<BOM>';
        case DOCUMENT:
            return '<DOC>';
        case FLOW_END:
            return '<FLOW_END>';
        case SCALAR:
            return '<SCALAR>';
        default:
            return JSON.stringify(token);
    }
}
/** Identify the type of a lexer token. May return `null` for unknown tokens. */
function tokenType(source) {
    switch (source) {
        case BOM:
            return 'byte-order-mark';
        case DOCUMENT:
            return 'doc-mode';
        case FLOW_END:
            return 'flow-error-end';
        case SCALAR:
            return 'scalar';
        case '---':
            return 'doc-start';
        case '...':
            return 'doc-end';
        case '':
        case '\n':
        case '\r\n':
            return 'newline';
        case '-':
            return 'seq-item-ind';
        case '?':
            return 'explicit-key-ind';
        case ':':
            return 'map-value-ind';
        case '{':
            return 'flow-map-start';
        case '}':
            return 'flow-map-end';
        case '[':
            return 'flow-seq-start';
        case ']':
            return 'flow-seq-end';
        case ',':
            return 'comma';
    }
    switch (source[0]) {
        case ' ':
        case '\t':
            return 'space';
        case '#':
            return 'comment';
        case '%':
            return 'directive-line';
        case '*':
            return 'alias';
        case '&':
            return 'anchor';
        case '!':
            return 'tag';
        case "'":
            return 'single-quoted-scalar';
        case '"':
            return 'double-quoted-scalar';
        case '|':
        case '>':
            return 'block-scalar-header';
    }
    return null;
}

exports.createScalarToken = cstScalar.createScalarToken;
exports.resolveAsScalar = cstScalar.resolveAsScalar;
exports.setScalarValue = cstScalar.setScalarValue;
exports.stringify = cstStringify.stringify;
exports.visit = cstVisit.visit;
exports.BOM = BOM;
exports.DOCUMENT = DOCUMENT;
exports.FLOW_END = FLOW_END;
exports.SCALAR = SCALAR;
exports.isCollection = isCollection;
exports.isScalar = isScalar;
exports.prettyToken = prettyToken;
exports.tokenType = tokenType;


/***/ }),

/***/ 4697:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var cst = __nccwpck_require__(8901);

/*
START -> stream

stream
  directive -> line-end -> stream
  indent + line-end -> stream
  [else] -> line-start

line-end
  comment -> line-end
  newline -> .
  input-end -> END

line-start
  doc-start -> doc
  doc-end -> stream
  [else] -> indent -> block-start

block-start
  seq-item-start -> block-start
  explicit-key-start -> block-start
  map-value-start -> block-start
  [else] -> doc

doc
  line-end -> line-start
  spaces -> doc
  anchor -> doc
  tag -> doc
  flow-start -> flow -> doc
  flow-end -> error -> doc
  seq-item-start -> error -> doc
  explicit-key-start -> error -> doc
  map-value-start -> doc
  alias -> doc
  quote-start -> quoted-scalar -> doc
  block-scalar-header -> line-end -> block-scalar(min) -> line-start
  [else] -> plain-scalar(false, min) -> doc

flow
  line-end -> flow
  spaces -> flow
  anchor -> flow
  tag -> flow
  flow-start -> flow -> flow
  flow-end -> .
  seq-item-start -> error -> flow
  explicit-key-start -> flow
  map-value-start -> flow
  alias -> flow
  quote-start -> quoted-scalar -> flow
  comma -> flow
  [else] -> plain-scalar(true, 0) -> flow

quoted-scalar
  quote-end -> .
  [else] -> quoted-scalar

block-scalar(min)
  newline + peek(indent < min) -> .
  [else] -> block-scalar(min)

plain-scalar(is-flow, min)
  scalar-end(is-flow) -> .
  peek(newline + (indent < min)) -> .
  [else] -> plain-scalar(min)
*/
function isEmpty(ch) {
    switch (ch) {
        case undefined:
        case ' ':
        case '\n':
        case '\r':
        case '\t':
            return true;
        default:
            return false;
    }
}
const hexDigits = new Set('0123456789ABCDEFabcdef');
const tagChars = new Set("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-#;/?:@&=+$_.!~*'()");
const flowIndicatorChars = new Set(',[]{}');
const invalidAnchorChars = new Set(' ,[]{}\n\r\t');
const isNotAnchorChar = (ch) => !ch || invalidAnchorChars.has(ch);
/**
 * Splits an input string into lexical tokens, i.e. smaller strings that are
 * easily identifiable by `tokens.tokenType()`.
 *
 * Lexing starts always in a "stream" context. Incomplete input may be buffered
 * until a complete token can be emitted.
 *
 * In addition to slices of the original input, the following control characters
 * may also be emitted:
 *
 * - `\x02` (Start of Text): A document starts with the next token
 * - `\x18` (Cancel): Unexpected end of flow-mode (indicates an error)
 * - `\x1f` (Unit Separator): Next token is a scalar value
 * - `\u{FEFF}` (Byte order mark): Emitted separately outside documents
 */
class Lexer {
    constructor() {
        /**
         * Flag indicating whether the end of the current buffer marks the end of
         * all input
         */
        this.atEnd = false;
        /**
         * Explicit indent set in block scalar header, as an offset from the current
         * minimum indent, so e.g. set to 1 from a header `|2+`. Set to -1 if not
         * explicitly set.
         */
        this.blockScalarIndent = -1;
        /**
         * Block scalars that include a + (keep) chomping indicator in their header
         * include trailing empty lines, which are otherwise excluded from the
         * scalar's contents.
         */
        this.blockScalarKeep = false;
        /** Current input */
        this.buffer = '';
        /**
         * Flag noting whether the map value indicator : can immediately follow this
         * node within a flow context.
         */
        this.flowKey = false;
        /** Count of surrounding flow collection levels. */
        this.flowLevel = 0;
        /**
         * Minimum level of indentation required for next lines to be parsed as a
         * part of the current scalar value.
         */
        this.indentNext = 0;
        /** Indentation level of the current line. */
        this.indentValue = 0;
        /** Position of the next \n character. */
        this.lineEndPos = null;
        /** Stores the state of the lexer if reaching the end of incpomplete input */
        this.next = null;
        /** A pointer to `buffer`; the current position of the lexer. */
        this.pos = 0;
    }
    /**
     * Generate YAML tokens from the `source` string. If `incomplete`,
     * a part of the last line may be left as a buffer for the next call.
     *
     * @returns A generator of lexical tokens
     */
    *lex(source, incomplete = false) {
        if (source) {
            if (typeof source !== 'string')
                throw TypeError('source is not a string');
            this.buffer = this.buffer ? this.buffer + source : source;
            this.lineEndPos = null;
        }
        this.atEnd = !incomplete;
        let next = this.next ?? 'stream';
        while (next && (incomplete || this.hasChars(1)))
            next = yield* this.parseNext(next);
    }
    atLineEnd() {
        let i = this.pos;
        let ch = this.buffer[i];
        while (ch === ' ' || ch === '\t')
            ch = this.buffer[++i];
        if (!ch || ch === '#' || ch === '\n')
            return true;
        if (ch === '\r')
            return this.buffer[i + 1] === '\n';
        return false;
    }
    charAt(n) {
        return this.buffer[this.pos + n];
    }
    continueScalar(offset) {
        let ch = this.buffer[offset];
        if (this.indentNext > 0) {
            let indent = 0;
            while (ch === ' ')
                ch = this.buffer[++indent + offset];
            if (ch === '\r') {
                const next = this.buffer[indent + offset + 1];
                if (next === '\n' || (!next && !this.atEnd))
                    return offset + indent + 1;
            }
            return ch === '\n' || indent >= this.indentNext || (!ch && !this.atEnd)
                ? offset + indent
                : -1;
        }
        if (ch === '-' || ch === '.') {
            const dt = this.buffer.substr(offset, 3);
            if ((dt === '---' || dt === '...') && isEmpty(this.buffer[offset + 3]))
                return -1;
        }
        return offset;
    }
    getLine() {
        let end = this.lineEndPos;
        if (typeof end !== 'number' || (end !== -1 && end < this.pos)) {
            end = this.buffer.indexOf('\n', this.pos);
            this.lineEndPos = end;
        }
        if (end === -1)
            return this.atEnd ? this.buffer.substring(this.pos) : null;
        if (this.buffer[end - 1] === '\r')
            end -= 1;
        return this.buffer.substring(this.pos, end);
    }
    hasChars(n) {
        return this.pos + n <= this.buffer.length;
    }
    setNext(state) {
        this.buffer = this.buffer.substring(this.pos);
        this.pos = 0;
        this.lineEndPos = null;
        this.next = state;
        return null;
    }
    peek(n) {
        return this.buffer.substr(this.pos, n);
    }
    *parseNext(next) {
        switch (next) {
            case 'stream':
                return yield* this.parseStream();
            case 'line-start':
                return yield* this.parseLineStart();
            case 'block-start':
                return yield* this.parseBlockStart();
            case 'doc':
                return yield* this.parseDocument();
            case 'flow':
                return yield* this.parseFlowCollection();
            case 'quoted-scalar':
                return yield* this.parseQuotedScalar();
            case 'block-scalar':
                return yield* this.parseBlockScalar();
            case 'plain-scalar':
                return yield* this.parsePlainScalar();
        }
    }
    *parseStream() {
        let line = this.getLine();
        if (line === null)
            return this.setNext('stream');
        if (line[0] === cst.BOM) {
            yield* this.pushCount(1);
            line = line.substring(1);
        }
        if (line[0] === '%') {
            let dirEnd = line.length;
            let cs = line.indexOf('#');
            while (cs !== -1) {
                const ch = line[cs - 1];
                if (ch === ' ' || ch === '\t') {
                    dirEnd = cs - 1;
                    break;
                }
                else {
                    cs = line.indexOf('#', cs + 1);
                }
            }
            while (true) {
                const ch = line[dirEnd - 1];
                if (ch === ' ' || ch === '\t')
                    dirEnd -= 1;
                else
                    break;
            }
            const n = (yield* this.pushCount(dirEnd)) + (yield* this.pushSpaces(true));
            yield* this.pushCount(line.length - n); // possible comment
            this.pushNewline();
            return 'stream';
        }
        if (this.atLineEnd()) {
            const sp = yield* this.pushSpaces(true);
            yield* this.pushCount(line.length - sp);
            yield* this.pushNewline();
            return 'stream';
        }
        yield cst.DOCUMENT;
        return yield* this.parseLineStart();
    }
    *parseLineStart() {
        const ch = this.charAt(0);
        if (!ch && !this.atEnd)
            return this.setNext('line-start');
        if (ch === '-' || ch === '.') {
            if (!this.atEnd && !this.hasChars(4))
                return this.setNext('line-start');
            const s = this.peek(3);
            if ((s === '---' || s === '...') && isEmpty(this.charAt(3))) {
                yield* this.pushCount(3);
                this.indentValue = 0;
                this.indentNext = 0;
                return s === '---' ? 'doc' : 'stream';
            }
        }
        this.indentValue = yield* this.pushSpaces(false);
        if (this.indentNext > this.indentValue && !isEmpty(this.charAt(1)))
            this.indentNext = this.indentValue;
        return yield* this.parseBlockStart();
    }
    *parseBlockStart() {
        const [ch0, ch1] = this.peek(2);
        if (!ch1 && !this.atEnd)
            return this.setNext('block-start');
        if ((ch0 === '-' || ch0 === '?' || ch0 === ':') && isEmpty(ch1)) {
            const n = (yield* this.pushCount(1)) + (yield* this.pushSpaces(true));
            this.indentNext = this.indentValue + 1;
            this.indentValue += n;
            return yield* this.parseBlockStart();
        }
        return 'doc';
    }
    *parseDocument() {
        yield* this.pushSpaces(true);
        const line = this.getLine();
        if (line === null)
            return this.setNext('doc');
        let n = yield* this.pushIndicators();
        switch (line[n]) {
            case '#':
                yield* this.pushCount(line.length - n);
            // fallthrough
            case undefined:
                yield* this.pushNewline();
                return yield* this.parseLineStart();
            case '{':
            case '[':
                yield* this.pushCount(1);
                this.flowKey = false;
                this.flowLevel = 1;
                return 'flow';
            case '}':
            case ']':
                // this is an error
                yield* this.pushCount(1);
                return 'doc';
            case '*':
                yield* this.pushUntil(isNotAnchorChar);
                return 'doc';
            case '"':
            case "'":
                return yield* this.parseQuotedScalar();
            case '|':
            case '>':
                n += yield* this.parseBlockScalarHeader();
                n += yield* this.pushSpaces(true);
                yield* this.pushCount(line.length - n);
                yield* this.pushNewline();
                return yield* this.parseBlockScalar();
            default:
                return yield* this.parsePlainScalar();
        }
    }
    *parseFlowCollection() {
        let nl, sp;
        let indent = -1;
        do {
            nl = yield* this.pushNewline();
            if (nl > 0) {
                sp = yield* this.pushSpaces(false);
                this.indentValue = indent = sp;
            }
            else {
                sp = 0;
            }
            sp += yield* this.pushSpaces(true);
        } while (nl + sp > 0);
        const line = this.getLine();
        if (line === null)
            return this.setNext('flow');
        if ((indent !== -1 && indent < this.indentNext && line[0] !== '#') ||
            (indent === 0 &&
                (line.startsWith('---') || line.startsWith('...')) &&
                isEmpty(line[3]))) {
            // Allowing for the terminal ] or } at the same (rather than greater)
            // indent level as the initial [ or { is technically invalid, but
            // failing here would be surprising to users.
            const atFlowEndMarker = indent === this.indentNext - 1 &&
                this.flowLevel === 1 &&
                (line[0] === ']' || line[0] === '}');
            if (!atFlowEndMarker) {
                // this is an error
                this.flowLevel = 0;
                yield cst.FLOW_END;
                return yield* this.parseLineStart();
            }
        }
        let n = 0;
        while (line[n] === ',') {
            n += yield* this.pushCount(1);
            n += yield* this.pushSpaces(true);
            this.flowKey = false;
        }
        n += yield* this.pushIndicators();
        switch (line[n]) {
            case undefined:
                return 'flow';
            case '#':
                yield* this.pushCount(line.length - n);
                return 'flow';
            case '{':
            case '[':
                yield* this.pushCount(1);
                this.flowKey = false;
                this.flowLevel += 1;
                return 'flow';
            case '}':
            case ']':
                yield* this.pushCount(1);
                this.flowKey = true;
                this.flowLevel -= 1;
                return this.flowLevel ? 'flow' : 'doc';
            case '*':
                yield* this.pushUntil(isNotAnchorChar);
                return 'flow';
            case '"':
            case "'":
                this.flowKey = true;
                return yield* this.parseQuotedScalar();
            case ':': {
                const next = this.charAt(1);
                if (this.flowKey || isEmpty(next) || next === ',') {
                    this.flowKey = false;
                    yield* this.pushCount(1);
                    yield* this.pushSpaces(true);
                    return 'flow';
                }
            }
            // fallthrough
            default:
                this.flowKey = false;
                return yield* this.parsePlainScalar();
        }
    }
    *parseQuotedScalar() {
        const quote = this.charAt(0);
        let end = this.buffer.indexOf(quote, this.pos + 1);
        if (quote === "'") {
            while (end !== -1 && this.buffer[end + 1] === "'")
                end = this.buffer.indexOf("'", end + 2);
        }
        else {
            // double-quote
            while (end !== -1) {
                let n = 0;
                while (this.buffer[end - 1 - n] === '\\')
                    n += 1;
                if (n % 2 === 0)
                    break;
                end = this.buffer.indexOf('"', end + 1);
            }
        }
        // Only looking for newlines within the quotes
        const qb = this.buffer.substring(0, end);
        let nl = qb.indexOf('\n', this.pos);
        if (nl !== -1) {
            while (nl !== -1) {
                const cs = this.continueScalar(nl + 1);
                if (cs === -1)
                    break;
                nl = qb.indexOf('\n', cs);
            }
            if (nl !== -1) {
                // this is an error caused by an unexpected unindent
                end = nl - (qb[nl - 1] === '\r' ? 2 : 1);
            }
        }
        if (end === -1) {
            if (!this.atEnd)
                return this.setNext('quoted-scalar');
            end = this.buffer.length;
        }
        yield* this.pushToIndex(end + 1, false);
        return this.flowLevel ? 'flow' : 'doc';
    }
    *parseBlockScalarHeader() {
        this.blockScalarIndent = -1;
        this.blockScalarKeep = false;
        let i = this.pos;
        while (true) {
            const ch = this.buffer[++i];
            if (ch === '+')
                this.blockScalarKeep = true;
            else if (ch > '0' && ch <= '9')
                this.blockScalarIndent = Number(ch) - 1;
            else if (ch !== '-')
                break;
        }
        return yield* this.pushUntil(ch => isEmpty(ch) || ch === '#');
    }
    *parseBlockScalar() {
        let nl = this.pos - 1; // may be -1 if this.pos === 0
        let indent = 0;
        let ch;
        loop: for (let i = this.pos; (ch = this.buffer[i]); ++i) {
            switch (ch) {
                case ' ':
                    indent += 1;
                    break;
                case '\n':
                    nl = i;
                    indent = 0;
                    break;
                case '\r': {
                    const next = this.buffer[i + 1];
                    if (!next && !this.atEnd)
                        return this.setNext('block-scalar');
                    if (next === '\n')
                        break;
                } // fallthrough
                default:
                    break loop;
            }
        }
        if (!ch && !this.atEnd)
            return this.setNext('block-scalar');
        if (indent >= this.indentNext) {
            if (this.blockScalarIndent === -1)
                this.indentNext = indent;
            else {
                this.indentNext =
                    this.blockScalarIndent + (this.indentNext === 0 ? 1 : this.indentNext);
            }
            do {
                const cs = this.continueScalar(nl + 1);
                if (cs === -1)
                    break;
                nl = this.buffer.indexOf('\n', cs);
            } while (nl !== -1);
            if (nl === -1) {
                if (!this.atEnd)
                    return this.setNext('block-scalar');
                nl = this.buffer.length;
            }
        }
        // Trailing insufficiently indented tabs are invalid.
        // To catch that during parsing, we include them in the block scalar value.
        let i = nl + 1;
        ch = this.buffer[i];
        while (ch === ' ')
            ch = this.buffer[++i];
        if (ch === '\t') {
            while (ch === '\t' || ch === ' ' || ch === '\r' || ch === '\n')
                ch = this.buffer[++i];
            nl = i - 1;
        }
        else if (!this.blockScalarKeep) {
            do {
                let i = nl - 1;
                let ch = this.buffer[i];
                if (ch === '\r')
                    ch = this.buffer[--i];
                const lastChar = i; // Drop the line if last char not more indented
                while (ch === ' ')
                    ch = this.buffer[--i];
                if (ch === '\n' && i >= this.pos && i + 1 + indent > lastChar)
                    nl = i;
                else
                    break;
            } while (true);
        }
        yield cst.SCALAR;
        yield* this.pushToIndex(nl + 1, true);
        return yield* this.parseLineStart();
    }
    *parsePlainScalar() {
        const inFlow = this.flowLevel > 0;
        let end = this.pos - 1;
        let i = this.pos - 1;
        let ch;
        while ((ch = this.buffer[++i])) {
            if (ch === ':') {
                const next = this.buffer[i + 1];
                if (isEmpty(next) || (inFlow && flowIndicatorChars.has(next)))
                    break;
                end = i;
            }
            else if (isEmpty(ch)) {
                let next = this.buffer[i + 1];
                if (ch === '\r') {
                    if (next === '\n') {
                        i += 1;
                        ch = '\n';
                        next = this.buffer[i + 1];
                    }
                    else
                        end = i;
                }
                if (next === '#' || (inFlow && flowIndicatorChars.has(next)))
                    break;
                if (ch === '\n') {
                    const cs = this.continueScalar(i + 1);
                    if (cs === -1)
                        break;
                    i = Math.max(i, cs - 2); // to advance, but still account for ' #'
                }
            }
            else {
                if (inFlow && flowIndicatorChars.has(ch))
                    break;
                end = i;
            }
        }
        if (!ch && !this.atEnd)
            return this.setNext('plain-scalar');
        yield cst.SCALAR;
        yield* this.pushToIndex(end + 1, true);
        return inFlow ? 'flow' : 'doc';
    }
    *pushCount(n) {
        if (n > 0) {
            yield this.buffer.substr(this.pos, n);
            this.pos += n;
            return n;
        }
        return 0;
    }
    *pushToIndex(i, allowEmpty) {
        const s = this.buffer.slice(this.pos, i);
        if (s) {
            yield s;
            this.pos += s.length;
            return s.length;
        }
        else if (allowEmpty)
            yield '';
        return 0;
    }
    *pushIndicators() {
        switch (this.charAt(0)) {
            case '!':
                return ((yield* this.pushTag()) +
                    (yield* this.pushSpaces(true)) +
                    (yield* this.pushIndicators()));
            case '&':
                return ((yield* this.pushUntil(isNotAnchorChar)) +
                    (yield* this.pushSpaces(true)) +
                    (yield* this.pushIndicators()));
            case '-': // this is an error
            case '?': // this is an error outside flow collections
            case ':': {
                const inFlow = this.flowLevel > 0;
                const ch1 = this.charAt(1);
                if (isEmpty(ch1) || (inFlow && flowIndicatorChars.has(ch1))) {
                    if (!inFlow)
                        this.indentNext = this.indentValue + 1;
                    else if (this.flowKey)
                        this.flowKey = false;
                    return ((yield* this.pushCount(1)) +
                        (yield* this.pushSpaces(true)) +
                        (yield* this.pushIndicators()));
                }
            }
        }
        return 0;
    }
    *pushTag() {
        if (this.charAt(1) === '<') {
            let i = this.pos + 2;
            let ch = this.buffer[i];
            while (!isEmpty(ch) && ch !== '>')
                ch = this.buffer[++i];
            return yield* this.pushToIndex(ch === '>' ? i + 1 : i, false);
        }
        else {
            let i = this.pos + 1;
            let ch = this.buffer[i];
            while (ch) {
                if (tagChars.has(ch))
                    ch = this.buffer[++i];
                else if (ch === '%' &&
                    hexDigits.has(this.buffer[i + 1]) &&
                    hexDigits.has(this.buffer[i + 2])) {
                    ch = this.buffer[(i += 3)];
                }
                else
                    break;
            }
            return yield* this.pushToIndex(i, false);
        }
    }
    *pushNewline() {
        const ch = this.buffer[this.pos];
        if (ch === '\n')
            return yield* this.pushCount(1);
        else if (ch === '\r' && this.charAt(1) === '\n')
            return yield* this.pushCount(2);
        else
            return 0;
    }
    *pushSpaces(allowTabs) {
        let i = this.pos - 1;
        let ch;
        do {
            ch = this.buffer[++i];
        } while (ch === ' ' || (allowTabs && ch === '\t'));
        const n = i - this.pos;
        if (n > 0) {
            yield this.buffer.substr(this.pos, n);
            this.pos = i;
        }
        return n;
    }
    *pushUntil(test) {
        let i = this.pos;
        let ch = this.buffer[i];
        while (!test(ch))
            ch = this.buffer[++i];
        return yield* this.pushToIndex(i, false);
    }
}

exports.Lexer = Lexer;


/***/ }),

/***/ 7588:
/***/ ((__unused_webpack_module, exports) => {



/**
 * Tracks newlines during parsing in order to provide an efficient API for
 * determining the one-indexed `{ line, col }` position for any offset
 * within the input.
 */
class LineCounter {
    constructor() {
        this.lineStarts = [];
        /**
         * Should be called in ascending order. Otherwise, call
         * `lineCounter.lineStarts.sort()` before calling `linePos()`.
         */
        this.addNewLine = (offset) => this.lineStarts.push(offset);
        /**
         * Performs a binary search and returns the 1-indexed { line, col }
         * position of `offset`. If `line === 0`, `addNewLine` has never been
         * called or `offset` is before the first known newline.
         */
        this.linePos = (offset) => {
            let low = 0;
            let high = this.lineStarts.length;
            while (low < high) {
                const mid = (low + high) >> 1; // Math.floor((low + high) / 2)
                if (this.lineStarts[mid] < offset)
                    low = mid + 1;
                else
                    high = mid;
            }
            if (this.lineStarts[low] === offset)
                return { line: low + 1, col: 1 };
            if (low === 0)
                return { line: 0, col: offset };
            const start = this.lineStarts[low - 1];
            return { line: low, col: offset - start + 1 };
        };
    }
}

exports.LineCounter = LineCounter;


/***/ }),

/***/ 6352:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var node_process = __nccwpck_require__(932);
var cst = __nccwpck_require__(8901);
var lexer = __nccwpck_require__(4697);

function includesToken(list, type) {
    for (let i = 0; i < list.length; ++i)
        if (list[i].type === type)
            return true;
    return false;
}
function findNonEmptyIndex(list) {
    for (let i = 0; i < list.length; ++i) {
        switch (list[i].type) {
            case 'space':
            case 'comment':
            case 'newline':
                break;
            default:
                return i;
        }
    }
    return -1;
}
function isFlowToken(token) {
    switch (token?.type) {
        case 'alias':
        case 'scalar':
        case 'single-quoted-scalar':
        case 'double-quoted-scalar':
        case 'flow-collection':
            return true;
        default:
            return false;
    }
}
function getPrevProps(parent) {
    switch (parent.type) {
        case 'document':
            return parent.start;
        case 'block-map': {
            const it = parent.items[parent.items.length - 1];
            return it.sep ?? it.start;
        }
        case 'block-seq':
            return parent.items[parent.items.length - 1].start;
        /* istanbul ignore next should not happen */
        default:
            return [];
    }
}
/** Note: May modify input array */
function getFirstKeyStartProps(prev) {
    if (prev.length === 0)
        return [];
    let i = prev.length;
    loop: while (--i >= 0) {
        switch (prev[i].type) {
            case 'doc-start':
            case 'explicit-key-ind':
            case 'map-value-ind':
            case 'seq-item-ind':
            case 'newline':
                break loop;
        }
    }
    while (prev[++i]?.type === 'space') {
        /* loop */
    }
    return prev.splice(i, prev.length);
}
function fixFlowSeqItems(fc) {
    if (fc.start.type === 'flow-seq-start') {
        for (const it of fc.items) {
            if (it.sep &&
                !it.value &&
                !includesToken(it.start, 'explicit-key-ind') &&
                !includesToken(it.sep, 'map-value-ind')) {
                if (it.key)
                    it.value = it.key;
                delete it.key;
                if (isFlowToken(it.value)) {
                    if (it.value.end)
                        Array.prototype.push.apply(it.value.end, it.sep);
                    else
                        it.value.end = it.sep;
                }
                else
                    Array.prototype.push.apply(it.start, it.sep);
                delete it.sep;
            }
        }
    }
}
/**
 * A YAML concrete syntax tree (CST) parser
 *
 * ```ts
 * const src: string = ...
 * for (const token of new Parser().parse(src)) {
 *   // token: Token
 * }
 * ```
 *
 * To use the parser with a user-provided lexer:
 *
 * ```ts
 * function* parse(source: string, lexer: Lexer) {
 *   const parser = new Parser()
 *   for (const lexeme of lexer.lex(source))
 *     yield* parser.next(lexeme)
 *   yield* parser.end()
 * }
 *
 * const src: string = ...
 * const lexer = new Lexer()
 * for (const token of parse(src, lexer)) {
 *   // token: Token
 * }
 * ```
 */
class Parser {
    /**
     * @param onNewLine - If defined, called separately with the start position of
     *   each new line (in `parse()`, including the start of input).
     */
    constructor(onNewLine) {
        /** If true, space and sequence indicators count as indentation */
        this.atNewLine = true;
        /** If true, next token is a scalar value */
        this.atScalar = false;
        /** Current indentation level */
        this.indent = 0;
        /** Current offset since the start of parsing */
        this.offset = 0;
        /** On the same line with a block map key */
        this.onKeyLine = false;
        /** Top indicates the node that's currently being built */
        this.stack = [];
        /** The source of the current token, set in parse() */
        this.source = '';
        /** The type of the current token, set in parse() */
        this.type = '';
        // Must be defined after `next()`
        this.lexer = new lexer.Lexer();
        this.onNewLine = onNewLine;
    }
    /**
     * Parse `source` as a YAML stream.
     * If `incomplete`, a part of the last line may be left as a buffer for the next call.
     *
     * Errors are not thrown, but yielded as `{ type: 'error', message }` tokens.
     *
     * @returns A generator of tokens representing each directive, document, and other structure.
     */
    *parse(source, incomplete = false) {
        if (this.onNewLine && this.offset === 0)
            this.onNewLine(0);
        for (const lexeme of this.lexer.lex(source, incomplete))
            yield* this.next(lexeme);
        if (!incomplete)
            yield* this.end();
    }
    /**
     * Advance the parser by the `source` of one lexical token.
     */
    *next(source) {
        this.source = source;
        if (node_process.env.LOG_TOKENS)
            console.log('|', cst.prettyToken(source));
        if (this.atScalar) {
            this.atScalar = false;
            yield* this.step();
            this.offset += source.length;
            return;
        }
        const type = cst.tokenType(source);
        if (!type) {
            const message = `Not a YAML token: ${source}`;
            yield* this.pop({ type: 'error', offset: this.offset, message, source });
            this.offset += source.length;
        }
        else if (type === 'scalar') {
            this.atNewLine = false;
            this.atScalar = true;
            this.type = 'scalar';
        }
        else {
            this.type = type;
            yield* this.step();
            switch (type) {
                case 'newline':
                    this.atNewLine = true;
                    this.indent = 0;
                    if (this.onNewLine)
                        this.onNewLine(this.offset + source.length);
                    break;
                case 'space':
                    if (this.atNewLine && source[0] === ' ')
                        this.indent += source.length;
                    break;
                case 'explicit-key-ind':
                case 'map-value-ind':
                case 'seq-item-ind':
                    if (this.atNewLine)
                        this.indent += source.length;
                    break;
                case 'doc-mode':
                case 'flow-error-end':
                    return;
                default:
                    this.atNewLine = false;
            }
            this.offset += source.length;
        }
    }
    /** Call at end of input to push out any remaining constructions */
    *end() {
        while (this.stack.length > 0)
            yield* this.pop();
    }
    get sourceToken() {
        const st = {
            type: this.type,
            offset: this.offset,
            indent: this.indent,
            source: this.source
        };
        return st;
    }
    *step() {
        const top = this.peek(1);
        if (this.type === 'doc-end' && top?.type !== 'doc-end') {
            while (this.stack.length > 0)
                yield* this.pop();
            this.stack.push({
                type: 'doc-end',
                offset: this.offset,
                source: this.source
            });
            return;
        }
        if (!top)
            return yield* this.stream();
        switch (top.type) {
            case 'document':
                return yield* this.document(top);
            case 'alias':
            case 'scalar':
            case 'single-quoted-scalar':
            case 'double-quoted-scalar':
                return yield* this.scalar(top);
            case 'block-scalar':
                return yield* this.blockScalar(top);
            case 'block-map':
                return yield* this.blockMap(top);
            case 'block-seq':
                return yield* this.blockSequence(top);
            case 'flow-collection':
                return yield* this.flowCollection(top);
            case 'doc-end':
                return yield* this.documentEnd(top);
        }
        /* istanbul ignore next should not happen */
        yield* this.pop();
    }
    peek(n) {
        return this.stack[this.stack.length - n];
    }
    *pop(error) {
        const token = error ?? this.stack.pop();
        /* istanbul ignore if should not happen */
        if (!token) {
            const message = 'Tried to pop an empty stack';
            yield { type: 'error', offset: this.offset, source: '', message };
        }
        else if (this.stack.length === 0) {
            yield token;
        }
        else {
            const top = this.peek(1);
            if (token.type === 'block-scalar') {
                // Block scalars use their parent rather than header indent
                token.indent = 'indent' in top ? top.indent : 0;
            }
            else if (token.type === 'flow-collection' && top.type === 'document') {
                // Ignore all indent for top-level flow collections
                token.indent = 0;
            }
            if (token.type === 'flow-collection')
                fixFlowSeqItems(token);
            switch (top.type) {
                case 'document':
                    top.value = token;
                    break;
                case 'block-scalar':
                    top.props.push(token); // error
                    break;
                case 'block-map': {
                    const it = top.items[top.items.length - 1];
                    if (it.value) {
                        top.items.push({ start: [], key: token, sep: [] });
                        this.onKeyLine = true;
                        return;
                    }
                    else if (it.sep) {
                        it.value = token;
                    }
                    else {
                        Object.assign(it, { key: token, sep: [] });
                        this.onKeyLine = !it.explicitKey;
                        return;
                    }
                    break;
                }
                case 'block-seq': {
                    const it = top.items[top.items.length - 1];
                    if (it.value)
                        top.items.push({ start: [], value: token });
                    else
                        it.value = token;
                    break;
                }
                case 'flow-collection': {
                    const it = top.items[top.items.length - 1];
                    if (!it || it.value)
                        top.items.push({ start: [], key: token, sep: [] });
                    else if (it.sep)
                        it.value = token;
                    else
                        Object.assign(it, { key: token, sep: [] });
                    return;
                }
                /* istanbul ignore next should not happen */
                default:
                    yield* this.pop();
                    yield* this.pop(token);
            }
            if ((top.type === 'document' ||
                top.type === 'block-map' ||
                top.type === 'block-seq') &&
                (token.type === 'block-map' || token.type === 'block-seq')) {
                const last = token.items[token.items.length - 1];
                if (last &&
                    !last.sep &&
                    !last.value &&
                    last.start.length > 0 &&
                    findNonEmptyIndex(last.start) === -1 &&
                    (token.indent === 0 ||
                        last.start.every(st => st.type !== 'comment' || st.indent < token.indent))) {
                    if (top.type === 'document')
                        top.end = last.start;
                    else
                        top.items.push({ start: last.start });
                    token.items.splice(-1, 1);
                }
            }
        }
    }
    *stream() {
        switch (this.type) {
            case 'directive-line':
                yield { type: 'directive', offset: this.offset, source: this.source };
                return;
            case 'byte-order-mark':
            case 'space':
            case 'comment':
            case 'newline':
                yield this.sourceToken;
                return;
            case 'doc-mode':
            case 'doc-start': {
                const doc = {
                    type: 'document',
                    offset: this.offset,
                    start: []
                };
                if (this.type === 'doc-start')
                    doc.start.push(this.sourceToken);
                this.stack.push(doc);
                return;
            }
        }
        yield {
            type: 'error',
            offset: this.offset,
            message: `Unexpected ${this.type} token in YAML stream`,
            source: this.source
        };
    }
    *document(doc) {
        if (doc.value)
            return yield* this.lineEnd(doc);
        switch (this.type) {
            case 'doc-start': {
                if (findNonEmptyIndex(doc.start) !== -1) {
                    yield* this.pop();
                    yield* this.step();
                }
                else
                    doc.start.push(this.sourceToken);
                return;
            }
            case 'anchor':
            case 'tag':
            case 'space':
            case 'comment':
            case 'newline':
                doc.start.push(this.sourceToken);
                return;
        }
        const bv = this.startBlockValue(doc);
        if (bv)
            this.stack.push(bv);
        else {
            yield {
                type: 'error',
                offset: this.offset,
                message: `Unexpected ${this.type} token in YAML document`,
                source: this.source
            };
        }
    }
    *scalar(scalar) {
        if (this.type === 'map-value-ind') {
            const prev = getPrevProps(this.peek(2));
            const start = getFirstKeyStartProps(prev);
            let sep;
            if (scalar.end) {
                sep = scalar.end;
                sep.push(this.sourceToken);
                delete scalar.end;
            }
            else
                sep = [this.sourceToken];
            const map = {
                type: 'block-map',
                offset: scalar.offset,
                indent: scalar.indent,
                items: [{ start, key: scalar, sep }]
            };
            this.onKeyLine = true;
            this.stack[this.stack.length - 1] = map;
        }
        else
            yield* this.lineEnd(scalar);
    }
    *blockScalar(scalar) {
        switch (this.type) {
            case 'space':
            case 'comment':
            case 'newline':
                scalar.props.push(this.sourceToken);
                return;
            case 'scalar':
                scalar.source = this.source;
                // block-scalar source includes trailing newline
                this.atNewLine = true;
                this.indent = 0;
                if (this.onNewLine) {
                    let nl = this.source.indexOf('\n') + 1;
                    while (nl !== 0) {
                        this.onNewLine(this.offset + nl);
                        nl = this.source.indexOf('\n', nl) + 1;
                    }
                }
                yield* this.pop();
                break;
            /* istanbul ignore next should not happen */
            default:
                yield* this.pop();
                yield* this.step();
        }
    }
    *blockMap(map) {
        const it = map.items[map.items.length - 1];
        // it.sep is true-ish if pair already has key or : separator
        switch (this.type) {
            case 'newline':
                this.onKeyLine = false;
                if (it.value) {
                    const end = 'end' in it.value ? it.value.end : undefined;
                    const last = Array.isArray(end) ? end[end.length - 1] : undefined;
                    if (last?.type === 'comment')
                        end?.push(this.sourceToken);
                    else
                        map.items.push({ start: [this.sourceToken] });
                }
                else if (it.sep) {
                    it.sep.push(this.sourceToken);
                }
                else {
                    it.start.push(this.sourceToken);
                }
                return;
            case 'space':
            case 'comment':
                if (it.value) {
                    map.items.push({ start: [this.sourceToken] });
                }
                else if (it.sep) {
                    it.sep.push(this.sourceToken);
                }
                else {
                    if (this.atIndentedComment(it.start, map.indent)) {
                        const prev = map.items[map.items.length - 2];
                        const end = prev?.value?.end;
                        if (Array.isArray(end)) {
                            Array.prototype.push.apply(end, it.start);
                            end.push(this.sourceToken);
                            map.items.pop();
                            return;
                        }
                    }
                    it.start.push(this.sourceToken);
                }
                return;
        }
        if (this.indent >= map.indent) {
            const atMapIndent = !this.onKeyLine && this.indent === map.indent;
            const atNextItem = atMapIndent &&
                (it.sep || it.explicitKey) &&
                this.type !== 'seq-item-ind';
            // For empty nodes, assign newline-separated not indented empty tokens to following node
            let start = [];
            if (atNextItem && it.sep && !it.value) {
                const nl = [];
                for (let i = 0; i < it.sep.length; ++i) {
                    const st = it.sep[i];
                    switch (st.type) {
                        case 'newline':
                            nl.push(i);
                            break;
                        case 'space':
                            break;
                        case 'comment':
                            if (st.indent > map.indent)
                                nl.length = 0;
                            break;
                        default:
                            nl.length = 0;
                    }
                }
                if (nl.length >= 2)
                    start = it.sep.splice(nl[1]);
            }
            switch (this.type) {
                case 'anchor':
                case 'tag':
                    if (atNextItem || it.value) {
                        start.push(this.sourceToken);
                        map.items.push({ start });
                        this.onKeyLine = true;
                    }
                    else if (it.sep) {
                        it.sep.push(this.sourceToken);
                    }
                    else {
                        it.start.push(this.sourceToken);
                    }
                    return;
                case 'explicit-key-ind':
                    if (!it.sep && !it.explicitKey) {
                        it.start.push(this.sourceToken);
                        it.explicitKey = true;
                    }
                    else if (atNextItem || it.value) {
                        start.push(this.sourceToken);
                        map.items.push({ start, explicitKey: true });
                    }
                    else {
                        this.stack.push({
                            type: 'block-map',
                            offset: this.offset,
                            indent: this.indent,
                            items: [{ start: [this.sourceToken], explicitKey: true }]
                        });
                    }
                    this.onKeyLine = true;
                    return;
                case 'map-value-ind':
                    if (it.explicitKey) {
                        if (!it.sep) {
                            if (includesToken(it.start, 'newline')) {
                                Object.assign(it, { key: null, sep: [this.sourceToken] });
                            }
                            else {
                                const start = getFirstKeyStartProps(it.start);
                                this.stack.push({
                                    type: 'block-map',
                                    offset: this.offset,
                                    indent: this.indent,
                                    items: [{ start, key: null, sep: [this.sourceToken] }]
                                });
                            }
                        }
                        else if (it.value) {
                            map.items.push({ start: [], key: null, sep: [this.sourceToken] });
                        }
                        else if (includesToken(it.sep, 'map-value-ind')) {
                            this.stack.push({
                                type: 'block-map',
                                offset: this.offset,
                                indent: this.indent,
                                items: [{ start, key: null, sep: [this.sourceToken] }]
                            });
                        }
                        else if (isFlowToken(it.key) &&
                            !includesToken(it.sep, 'newline')) {
                            const start = getFirstKeyStartProps(it.start);
                            const key = it.key;
                            const sep = it.sep;
                            sep.push(this.sourceToken);
                            // @ts-expect-error type guard is wrong here
                            delete it.key;
                            // @ts-expect-error type guard is wrong here
                            delete it.sep;
                            this.stack.push({
                                type: 'block-map',
                                offset: this.offset,
                                indent: this.indent,
                                items: [{ start, key, sep }]
                            });
                        }
                        else if (start.length > 0) {
                            // Not actually at next item
                            it.sep = it.sep.concat(start, this.sourceToken);
                        }
                        else {
                            it.sep.push(this.sourceToken);
                        }
                    }
                    else {
                        if (!it.sep) {
                            Object.assign(it, { key: null, sep: [this.sourceToken] });
                        }
                        else if (it.value || atNextItem) {
                            map.items.push({ start, key: null, sep: [this.sourceToken] });
                        }
                        else if (includesToken(it.sep, 'map-value-ind')) {
                            this.stack.push({
                                type: 'block-map',
                                offset: this.offset,
                                indent: this.indent,
                                items: [{ start: [], key: null, sep: [this.sourceToken] }]
                            });
                        }
                        else {
                            it.sep.push(this.sourceToken);
                        }
                    }
                    this.onKeyLine = true;
                    return;
                case 'alias':
                case 'scalar':
                case 'single-quoted-scalar':
                case 'double-quoted-scalar': {
                    const fs = this.flowScalar(this.type);
                    if (atNextItem || it.value) {
                        map.items.push({ start, key: fs, sep: [] });
                        this.onKeyLine = true;
                    }
                    else if (it.sep) {
                        this.stack.push(fs);
                    }
                    else {
                        Object.assign(it, { key: fs, sep: [] });
                        this.onKeyLine = true;
                    }
                    return;
                }
                default: {
                    const bv = this.startBlockValue(map);
                    if (bv) {
                        if (bv.type === 'block-seq') {
                            if (!it.explicitKey &&
                                it.sep &&
                                !includesToken(it.sep, 'newline')) {
                                yield* this.pop({
                                    type: 'error',
                                    offset: this.offset,
                                    message: 'Unexpected block-seq-ind on same line with key',
                                    source: this.source
                                });
                                return;
                            }
                        }
                        else if (atMapIndent) {
                            map.items.push({ start });
                        }
                        this.stack.push(bv);
                        return;
                    }
                }
            }
        }
        yield* this.pop();
        yield* this.step();
    }
    *blockSequence(seq) {
        const it = seq.items[seq.items.length - 1];
        switch (this.type) {
            case 'newline':
                if (it.value) {
                    const end = 'end' in it.value ? it.value.end : undefined;
                    const last = Array.isArray(end) ? end[end.length - 1] : undefined;
                    if (last?.type === 'comment')
                        end?.push(this.sourceToken);
                    else
                        seq.items.push({ start: [this.sourceToken] });
                }
                else
                    it.start.push(this.sourceToken);
                return;
            case 'space':
            case 'comment':
                if (it.value)
                    seq.items.push({ start: [this.sourceToken] });
                else {
                    if (this.atIndentedComment(it.start, seq.indent)) {
                        const prev = seq.items[seq.items.length - 2];
                        const end = prev?.value?.end;
                        if (Array.isArray(end)) {
                            Array.prototype.push.apply(end, it.start);
                            end.push(this.sourceToken);
                            seq.items.pop();
                            return;
                        }
                    }
                    it.start.push(this.sourceToken);
                }
                return;
            case 'anchor':
            case 'tag':
                if (it.value || this.indent <= seq.indent)
                    break;
                it.start.push(this.sourceToken);
                return;
            case 'seq-item-ind':
                if (this.indent !== seq.indent)
                    break;
                if (it.value || includesToken(it.start, 'seq-item-ind'))
                    seq.items.push({ start: [this.sourceToken] });
                else
                    it.start.push(this.sourceToken);
                return;
        }
        if (this.indent > seq.indent) {
            const bv = this.startBlockValue(seq);
            if (bv) {
                this.stack.push(bv);
                return;
            }
        }
        yield* this.pop();
        yield* this.step();
    }
    *flowCollection(fc) {
        const it = fc.items[fc.items.length - 1];
        if (this.type === 'flow-error-end') {
            let top;
            do {
                yield* this.pop();
                top = this.peek(1);
            } while (top?.type === 'flow-collection');
        }
        else if (fc.end.length === 0) {
            switch (this.type) {
                case 'comma':
                case 'explicit-key-ind':
                    if (!it || it.sep)
                        fc.items.push({ start: [this.sourceToken] });
                    else
                        it.start.push(this.sourceToken);
                    return;
                case 'map-value-ind':
                    if (!it || it.value)
                        fc.items.push({ start: [], key: null, sep: [this.sourceToken] });
                    else if (it.sep)
                        it.sep.push(this.sourceToken);
                    else
                        Object.assign(it, { key: null, sep: [this.sourceToken] });
                    return;
                case 'space':
                case 'comment':
                case 'newline':
                case 'anchor':
                case 'tag':
                    if (!it || it.value)
                        fc.items.push({ start: [this.sourceToken] });
                    else if (it.sep)
                        it.sep.push(this.sourceToken);
                    else
                        it.start.push(this.sourceToken);
                    return;
                case 'alias':
                case 'scalar':
                case 'single-quoted-scalar':
                case 'double-quoted-scalar': {
                    const fs = this.flowScalar(this.type);
                    if (!it || it.value)
                        fc.items.push({ start: [], key: fs, sep: [] });
                    else if (it.sep)
                        this.stack.push(fs);
                    else
                        Object.assign(it, { key: fs, sep: [] });
                    return;
                }
                case 'flow-map-end':
                case 'flow-seq-end':
                    fc.end.push(this.sourceToken);
                    return;
            }
            const bv = this.startBlockValue(fc);
            /* istanbul ignore else should not happen */
            if (bv)
                this.stack.push(bv);
            else {
                yield* this.pop();
                yield* this.step();
            }
        }
        else {
            const parent = this.peek(2);
            if (parent.type === 'block-map' &&
                ((this.type === 'map-value-ind' && parent.indent === fc.indent) ||
                    (this.type === 'newline' &&
                        !parent.items[parent.items.length - 1].sep))) {
                yield* this.pop();
                yield* this.step();
            }
            else if (this.type === 'map-value-ind' &&
                parent.type !== 'flow-collection') {
                const prev = getPrevProps(parent);
                const start = getFirstKeyStartProps(prev);
                fixFlowSeqItems(fc);
                const sep = fc.end.splice(1, fc.end.length);
                sep.push(this.sourceToken);
                const map = {
                    type: 'block-map',
                    offset: fc.offset,
                    indent: fc.indent,
                    items: [{ start, key: fc, sep }]
                };
                this.onKeyLine = true;
                this.stack[this.stack.length - 1] = map;
            }
            else {
                yield* this.lineEnd(fc);
            }
        }
    }
    flowScalar(type) {
        if (this.onNewLine) {
            let nl = this.source.indexOf('\n') + 1;
            while (nl !== 0) {
                this.onNewLine(this.offset + nl);
                nl = this.source.indexOf('\n', nl) + 1;
            }
        }
        return {
            type,
            offset: this.offset,
            indent: this.indent,
            source: this.source
        };
    }
    startBlockValue(parent) {
        switch (this.type) {
            case 'alias':
            case 'scalar':
            case 'single-quoted-scalar':
            case 'double-quoted-scalar':
                return this.flowScalar(this.type);
            case 'block-scalar-header':
                return {
                    type: 'block-scalar',
                    offset: this.offset,
                    indent: this.indent,
                    props: [this.sourceToken],
                    source: ''
                };
            case 'flow-map-start':
            case 'flow-seq-start':
                return {
                    type: 'flow-collection',
                    offset: this.offset,
                    indent: this.indent,
                    start: this.sourceToken,
                    items: [],
                    end: []
                };
            case 'seq-item-ind':
                return {
                    type: 'block-seq',
                    offset: this.offset,
                    indent: this.indent,
                    items: [{ start: [this.sourceToken] }]
                };
            case 'explicit-key-ind': {
                this.onKeyLine = true;
                const prev = getPrevProps(parent);
                const start = getFirstKeyStartProps(prev);
                start.push(this.sourceToken);
                return {
                    type: 'block-map',
                    offset: this.offset,
                    indent: this.indent,
                    items: [{ start, explicitKey: true }]
                };
            }
            case 'map-value-ind': {
                this.onKeyLine = true;
                const prev = getPrevProps(parent);
                const start = getFirstKeyStartProps(prev);
                return {
                    type: 'block-map',
                    offset: this.offset,
                    indent: this.indent,
                    items: [{ start, key: null, sep: [this.sourceToken] }]
                };
            }
        }
        return null;
    }
    atIndentedComment(start, indent) {
        if (this.type !== 'comment')
            return false;
        if (this.indent <= indent)
            return false;
        return start.every(st => st.type === 'newline' || st.type === 'space');
    }
    *documentEnd(docEnd) {
        if (this.type !== 'doc-mode') {
            if (docEnd.end)
                docEnd.end.push(this.sourceToken);
            else
                docEnd.end = [this.sourceToken];
            if (this.type === 'newline')
                yield* this.pop();
        }
    }
    *lineEnd(token) {
        switch (this.type) {
            case 'comma':
            case 'doc-start':
            case 'doc-end':
            case 'flow-seq-end':
            case 'flow-map-end':
            case 'map-value-ind':
                yield* this.pop();
                yield* this.step();
                break;
            case 'newline':
                this.onKeyLine = false;
            // fallthrough
            case 'space':
            case 'comment':
            default:
                // all other values are errors
                if (token.end)
                    token.end.push(this.sourceToken);
                else
                    token.end = [this.sourceToken];
                if (this.type === 'newline')
                    yield* this.pop();
        }
    }
}

exports.Parser = Parser;


/***/ }),

/***/ 9839:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var composer = __nccwpck_require__(1520);
var Document = __nccwpck_require__(2893);
var errors = __nccwpck_require__(7816);
var log = __nccwpck_require__(8689);
var identity = __nccwpck_require__(695);
var lineCounter = __nccwpck_require__(7588);
var parser = __nccwpck_require__(6352);

function parseOptions(options) {
    const prettyErrors = options.prettyErrors !== false;
    const lineCounter$1 = options.lineCounter || (prettyErrors && new lineCounter.LineCounter()) || null;
    return { lineCounter: lineCounter$1, prettyErrors };
}
/**
 * Parse the input as a stream of YAML documents.
 *
 * Documents should be separated from each other by `...` or `---` marker lines.
 *
 * @returns If an empty `docs` array is returned, it will be of type
 *   EmptyStream and contain additional stream information. In
 *   TypeScript, you should use `'empty' in docs` as a type guard for it.
 */
function parseAllDocuments(source, options = {}) {
    const { lineCounter, prettyErrors } = parseOptions(options);
    const parser$1 = new parser.Parser(lineCounter?.addNewLine);
    const composer$1 = new composer.Composer(options);
    const docs = Array.from(composer$1.compose(parser$1.parse(source)));
    if (prettyErrors && lineCounter)
        for (const doc of docs) {
            doc.errors.forEach(errors.prettifyError(source, lineCounter));
            doc.warnings.forEach(errors.prettifyError(source, lineCounter));
        }
    if (docs.length > 0)
        return docs;
    return Object.assign([], { empty: true }, composer$1.streamInfo());
}
/** Parse an input string into a single YAML.Document */
function parseDocument(source, options = {}) {
    const { lineCounter, prettyErrors } = parseOptions(options);
    const parser$1 = new parser.Parser(lineCounter?.addNewLine);
    const composer$1 = new composer.Composer(options);
    // `doc` is always set by compose.end(true) at the very latest
    let doc = null;
    for (const _doc of composer$1.compose(parser$1.parse(source), true, source.length)) {
        if (!doc)
            doc = _doc;
        else if (doc.options.logLevel !== 'silent') {
            doc.errors.push(new errors.YAMLParseError(_doc.range.slice(0, 2), 'MULTIPLE_DOCS', 'Source contains multiple documents; please use YAML.parseAllDocuments()'));
            break;
        }
    }
    if (prettyErrors && lineCounter) {
        doc.errors.forEach(errors.prettifyError(source, lineCounter));
        doc.warnings.forEach(errors.prettifyError(source, lineCounter));
    }
    return doc;
}
function parse(src, reviver, options) {
    let _reviver = undefined;
    if (typeof reviver === 'function') {
        _reviver = reviver;
    }
    else if (options === undefined && reviver && typeof reviver === 'object') {
        options = reviver;
    }
    const doc = parseDocument(src, options);
    if (!doc)
        return null;
    doc.warnings.forEach(warning => log.warn(doc.options.logLevel, warning));
    if (doc.errors.length > 0) {
        if (doc.options.logLevel !== 'silent')
            throw doc.errors[0];
        else
            doc.errors = [];
    }
    return doc.toJS(Object.assign({ reviver: _reviver }, options));
}
function stringify(value, replacer, options) {
    let _replacer = null;
    if (typeof replacer === 'function' || Array.isArray(replacer)) {
        _replacer = replacer;
    }
    else if (options === undefined && replacer) {
        options = replacer;
    }
    if (typeof options === 'string')
        options = options.length;
    if (typeof options === 'number') {
        const indent = Math.round(options);
        options = indent < 1 ? undefined : indent > 8 ? { indent: 8 } : { indent };
    }
    if (value === undefined) {
        const { keepUndefined } = options ?? replacer ?? {};
        if (!keepUndefined)
            return undefined;
    }
    if (identity.isDocument(value) && !_replacer)
        return value.toString(options);
    return new Document.Document(value, _replacer, options).toString(options);
}

exports.parse = parse;
exports.parseAllDocuments = parseAllDocuments;
exports.parseDocument = parseDocument;
exports.stringify = stringify;


/***/ }),

/***/ 6800:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var map = __nccwpck_require__(5787);
var seq = __nccwpck_require__(2026);
var string = __nccwpck_require__(9984);
var tags = __nccwpck_require__(5618);

const sortMapEntriesByKey = (a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
class Schema {
    constructor({ compat, customTags, merge, resolveKnownTags, schema, sortMapEntries, toStringDefaults }) {
        this.compat = Array.isArray(compat)
            ? tags.getTags(compat, 'compat')
            : compat
                ? tags.getTags(null, compat)
                : null;
        this.name = (typeof schema === 'string' && schema) || 'core';
        this.knownTags = resolveKnownTags ? tags.coreKnownTags : {};
        this.tags = tags.getTags(customTags, this.name, merge);
        this.toStringOptions = toStringDefaults ?? null;
        Object.defineProperty(this, identity.MAP, { value: map.map });
        Object.defineProperty(this, identity.SCALAR, { value: string.string });
        Object.defineProperty(this, identity.SEQ, { value: seq.seq });
        // Used by createMap()
        this.sortMapEntries =
            typeof sortMapEntries === 'function'
                ? sortMapEntries
                : sortMapEntries === true
                    ? sortMapEntriesByKey
                    : null;
    }
    clone() {
        const copy = Object.create(Schema.prototype, Object.getOwnPropertyDescriptors(this));
        copy.tags = this.tags.slice();
        return copy;
    }
}

exports.Schema = Schema;


/***/ }),

/***/ 5787:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var YAMLMap = __nccwpck_require__(246);

const map = {
    collection: 'map',
    default: true,
    nodeClass: YAMLMap.YAMLMap,
    tag: 'tag:yaml.org,2002:map',
    resolve(map, onError) {
        if (!identity.isMap(map))
            onError('Expected a mapping for this tag');
        return map;
    },
    createNode: (schema, obj, ctx) => YAMLMap.YAMLMap.from(schema, obj, ctx)
};

exports.map = map;


/***/ }),

/***/ 9296:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);

const nullTag = {
    identify: value => value == null,
    createNode: () => new Scalar.Scalar(null),
    default: true,
    tag: 'tag:yaml.org,2002:null',
    test: /^(?:~|[Nn]ull|NULL)?$/,
    resolve: () => new Scalar.Scalar(null),
    stringify: ({ source }, ctx) => typeof source === 'string' && nullTag.test.test(source)
        ? source
        : ctx.options.nullStr
};

exports.nullTag = nullTag;


/***/ }),

/***/ 2026:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var YAMLSeq = __nccwpck_require__(6367);

const seq = {
    collection: 'seq',
    default: true,
    nodeClass: YAMLSeq.YAMLSeq,
    tag: 'tag:yaml.org,2002:seq',
    resolve(seq, onError) {
        if (!identity.isSeq(seq))
            onError('Expected a sequence for this tag');
        return seq;
    },
    createNode: (schema, obj, ctx) => YAMLSeq.YAMLSeq.from(schema, obj, ctx)
};

exports.seq = seq;


/***/ }),

/***/ 9984:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var stringifyString = __nccwpck_require__(5597);

const string = {
    identify: value => typeof value === 'string',
    default: true,
    tag: 'tag:yaml.org,2002:str',
    resolve: str => str,
    stringify(item, ctx, onComment, onChompKeep) {
        ctx = Object.assign({ actualString: true }, ctx);
        return stringifyString.stringifyString(item, ctx, onComment, onChompKeep);
    }
};

exports.string = string;


/***/ }),

/***/ 5575:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);

const boolTag = {
    identify: value => typeof value === 'boolean',
    default: true,
    tag: 'tag:yaml.org,2002:bool',
    test: /^(?:[Tt]rue|TRUE|[Ff]alse|FALSE)$/,
    resolve: str => new Scalar.Scalar(str[0] === 't' || str[0] === 'T'),
    stringify({ source, value }, ctx) {
        if (source && boolTag.test.test(source)) {
            const sv = source[0] === 't' || source[0] === 'T';
            if (value === sv)
                return source;
        }
        return value ? ctx.options.trueStr : ctx.options.falseStr;
    }
};

exports.boolTag = boolTag;


/***/ }),

/***/ 5253:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);
var stringifyNumber = __nccwpck_require__(1569);

const floatNaN = {
    identify: value => typeof value === 'number',
    default: true,
    tag: 'tag:yaml.org,2002:float',
    test: /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/,
    resolve: str => str.slice(-3).toLowerCase() === 'nan'
        ? NaN
        : str[0] === '-'
            ? Number.NEGATIVE_INFINITY
            : Number.POSITIVE_INFINITY,
    stringify: stringifyNumber.stringifyNumber
};
const floatExp = {
    identify: value => typeof value === 'number',
    default: true,
    tag: 'tag:yaml.org,2002:float',
    format: 'EXP',
    test: /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)[eE][-+]?[0-9]+$/,
    resolve: str => parseFloat(str),
    stringify(node) {
        const num = Number(node.value);
        return isFinite(num) ? num.toExponential() : stringifyNumber.stringifyNumber(node);
    }
};
const float = {
    identify: value => typeof value === 'number',
    default: true,
    tag: 'tag:yaml.org,2002:float',
    test: /^[-+]?(?:\.[0-9]+|[0-9]+\.[0-9]*)$/,
    resolve(str) {
        const node = new Scalar.Scalar(parseFloat(str));
        const dot = str.indexOf('.');
        if (dot !== -1 && str[str.length - 1] === '0')
            node.minFractionDigits = str.length - dot - 1;
        return node;
    },
    stringify: stringifyNumber.stringifyNumber
};

exports.float = float;
exports.floatExp = floatExp;
exports.floatNaN = floatNaN;


/***/ }),

/***/ 6514:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var stringifyNumber = __nccwpck_require__(1569);

const intIdentify = (value) => typeof value === 'bigint' || Number.isInteger(value);
const intResolve = (str, offset, radix, { intAsBigInt }) => (intAsBigInt ? BigInt(str) : parseInt(str.substring(offset), radix));
function intStringify(node, radix, prefix) {
    const { value } = node;
    if (intIdentify(value) && value >= 0)
        return prefix + value.toString(radix);
    return stringifyNumber.stringifyNumber(node);
}
const intOct = {
    identify: value => intIdentify(value) && value >= 0,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'OCT',
    test: /^0o[0-7]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 2, 8, opt),
    stringify: node => intStringify(node, 8, '0o')
};
const int = {
    identify: intIdentify,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    test: /^[-+]?[0-9]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 0, 10, opt),
    stringify: stringifyNumber.stringifyNumber
};
const intHex = {
    identify: value => intIdentify(value) && value >= 0,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'HEX',
    test: /^0x[0-9a-fA-F]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 2, 16, opt),
    stringify: node => intStringify(node, 16, '0x')
};

exports.int = int;
exports.intHex = intHex;
exports.intOct = intOct;


/***/ }),

/***/ 4128:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var map = __nccwpck_require__(5787);
var _null = __nccwpck_require__(9296);
var seq = __nccwpck_require__(2026);
var string = __nccwpck_require__(9984);
var bool = __nccwpck_require__(5575);
var float = __nccwpck_require__(5253);
var int = __nccwpck_require__(6514);

const schema = [
    map.map,
    seq.seq,
    string.string,
    _null.nullTag,
    bool.boolTag,
    int.intOct,
    int.int,
    int.intHex,
    float.floatNaN,
    float.floatExp,
    float.float
];

exports.schema = schema;


/***/ }),

/***/ 519:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);
var map = __nccwpck_require__(5787);
var seq = __nccwpck_require__(2026);

function intIdentify(value) {
    return typeof value === 'bigint' || Number.isInteger(value);
}
const stringifyJSON = ({ value }) => JSON.stringify(value);
const jsonScalars = [
    {
        identify: value => typeof value === 'string',
        default: true,
        tag: 'tag:yaml.org,2002:str',
        resolve: str => str,
        stringify: stringifyJSON
    },
    {
        identify: value => value == null,
        createNode: () => new Scalar.Scalar(null),
        default: true,
        tag: 'tag:yaml.org,2002:null',
        test: /^null$/,
        resolve: () => null,
        stringify: stringifyJSON
    },
    {
        identify: value => typeof value === 'boolean',
        default: true,
        tag: 'tag:yaml.org,2002:bool',
        test: /^true$|^false$/,
        resolve: str => str === 'true',
        stringify: stringifyJSON
    },
    {
        identify: intIdentify,
        default: true,
        tag: 'tag:yaml.org,2002:int',
        test: /^-?(?:0|[1-9][0-9]*)$/,
        resolve: (str, _onError, { intAsBigInt }) => intAsBigInt ? BigInt(str) : parseInt(str, 10),
        stringify: ({ value }) => intIdentify(value) ? value.toString() : JSON.stringify(value)
    },
    {
        identify: value => typeof value === 'number',
        default: true,
        tag: 'tag:yaml.org,2002:float',
        test: /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?$/,
        resolve: str => parseFloat(str),
        stringify: stringifyJSON
    }
];
const jsonError = {
    default: true,
    tag: '',
    test: /^/,
    resolve(str, onError) {
        onError(`Unresolved plain scalar ${JSON.stringify(str)}`);
        return str;
    }
};
const schema = [map.map, seq.seq].concat(jsonScalars, jsonError);

exports.schema = schema;


/***/ }),

/***/ 5618:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var map = __nccwpck_require__(5787);
var _null = __nccwpck_require__(9296);
var seq = __nccwpck_require__(2026);
var string = __nccwpck_require__(9984);
var bool = __nccwpck_require__(5575);
var float = __nccwpck_require__(5253);
var int = __nccwpck_require__(6514);
var schema = __nccwpck_require__(4128);
var schema$1 = __nccwpck_require__(519);
var binary = __nccwpck_require__(4035);
var merge = __nccwpck_require__(2788);
var omap = __nccwpck_require__(8911);
var pairs = __nccwpck_require__(833);
var schema$2 = __nccwpck_require__(7177);
var set = __nccwpck_require__(7656);
var timestamp = __nccwpck_require__(6320);

const schemas = new Map([
    ['core', schema.schema],
    ['failsafe', [map.map, seq.seq, string.string]],
    ['json', schema$1.schema],
    ['yaml11', schema$2.schema],
    ['yaml-1.1', schema$2.schema]
]);
const tagsByName = {
    binary: binary.binary,
    bool: bool.boolTag,
    float: float.float,
    floatExp: float.floatExp,
    floatNaN: float.floatNaN,
    floatTime: timestamp.floatTime,
    int: int.int,
    intHex: int.intHex,
    intOct: int.intOct,
    intTime: timestamp.intTime,
    map: map.map,
    merge: merge.merge,
    null: _null.nullTag,
    omap: omap.omap,
    pairs: pairs.pairs,
    seq: seq.seq,
    set: set.set,
    timestamp: timestamp.timestamp
};
const coreKnownTags = {
    'tag:yaml.org,2002:binary': binary.binary,
    'tag:yaml.org,2002:merge': merge.merge,
    'tag:yaml.org,2002:omap': omap.omap,
    'tag:yaml.org,2002:pairs': pairs.pairs,
    'tag:yaml.org,2002:set': set.set,
    'tag:yaml.org,2002:timestamp': timestamp.timestamp
};
function getTags(customTags, schemaName, addMergeTag) {
    const schemaTags = schemas.get(schemaName);
    if (schemaTags && !customTags) {
        return addMergeTag && !schemaTags.includes(merge.merge)
            ? schemaTags.concat(merge.merge)
            : schemaTags.slice();
    }
    let tags = schemaTags;
    if (!tags) {
        if (Array.isArray(customTags))
            tags = [];
        else {
            const keys = Array.from(schemas.keys())
                .filter(key => key !== 'yaml11')
                .map(key => JSON.stringify(key))
                .join(', ');
            throw new Error(`Unknown schema "${schemaName}"; use one of ${keys} or define customTags array`);
        }
    }
    if (Array.isArray(customTags)) {
        for (const tag of customTags)
            tags = tags.concat(tag);
    }
    else if (typeof customTags === 'function') {
        tags = customTags(tags.slice());
    }
    if (addMergeTag)
        tags = tags.concat(merge.merge);
    return tags.reduce((tags, tag) => {
        const tagObj = typeof tag === 'string' ? tagsByName[tag] : tag;
        if (!tagObj) {
            const tagName = JSON.stringify(tag);
            const keys = Object.keys(tagsByName)
                .map(key => JSON.stringify(key))
                .join(', ');
            throw new Error(`Unknown custom tag ${tagName}; use one of ${keys}`);
        }
        if (!tags.includes(tagObj))
            tags.push(tagObj);
        return tags;
    }, []);
}

exports.coreKnownTags = coreKnownTags;
exports.getTags = getTags;


/***/ }),

/***/ 4035:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var node_buffer = __nccwpck_require__(181);
var Scalar = __nccwpck_require__(7653);
var stringifyString = __nccwpck_require__(5597);

const binary = {
    identify: value => value instanceof Uint8Array, // Buffer inherits from Uint8Array
    default: false,
    tag: 'tag:yaml.org,2002:binary',
    /**
     * Returns a Buffer in node and an Uint8Array in browsers
     *
     * To use the resulting buffer as an image, you'll want to do something like:
     *
     *   const blob = new Blob([buffer], { type: 'image/jpeg' })
     *   document.querySelector('#photo').src = URL.createObjectURL(blob)
     */
    resolve(src, onError) {
        if (typeof node_buffer.Buffer === 'function') {
            return node_buffer.Buffer.from(src, 'base64');
        }
        else if (typeof atob === 'function') {
            // On IE 11, atob() can't handle newlines
            const str = atob(src.replace(/[\n\r]/g, ''));
            const buffer = new Uint8Array(str.length);
            for (let i = 0; i < str.length; ++i)
                buffer[i] = str.charCodeAt(i);
            return buffer;
        }
        else {
            onError('This environment does not support reading binary tags; either Buffer or atob is required');
            return src;
        }
    },
    stringify({ comment, type, value }, ctx, onComment, onChompKeep) {
        if (!value)
            return '';
        const buf = value; // checked earlier by binary.identify()
        let str;
        if (typeof node_buffer.Buffer === 'function') {
            str =
                buf instanceof node_buffer.Buffer
                    ? buf.toString('base64')
                    : node_buffer.Buffer.from(buf.buffer).toString('base64');
        }
        else if (typeof btoa === 'function') {
            let s = '';
            for (let i = 0; i < buf.length; ++i)
                s += String.fromCharCode(buf[i]);
            str = btoa(s);
        }
        else {
            throw new Error('This environment does not support writing binary tags; either Buffer or btoa is required');
        }
        type ?? (type = Scalar.Scalar.BLOCK_LITERAL);
        if (type !== Scalar.Scalar.QUOTE_DOUBLE) {
            const lineWidth = Math.max(ctx.options.lineWidth - ctx.indent.length, ctx.options.minContentWidth);
            const n = Math.ceil(str.length / lineWidth);
            const lines = new Array(n);
            for (let i = 0, o = 0; i < n; ++i, o += lineWidth) {
                lines[i] = str.substr(o, lineWidth);
            }
            str = lines.join(type === Scalar.Scalar.BLOCK_LITERAL ? '\n' : ' ');
        }
        return stringifyString.stringifyString({ comment, type, value: str }, ctx, onComment, onChompKeep);
    }
};

exports.binary = binary;


/***/ }),

/***/ 9502:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);

function boolStringify({ value, source }, ctx) {
    const boolObj = value ? trueTag : falseTag;
    if (source && boolObj.test.test(source))
        return source;
    return value ? ctx.options.trueStr : ctx.options.falseStr;
}
const trueTag = {
    identify: value => value === true,
    default: true,
    tag: 'tag:yaml.org,2002:bool',
    test: /^(?:Y|y|[Yy]es|YES|[Tt]rue|TRUE|[Oo]n|ON)$/,
    resolve: () => new Scalar.Scalar(true),
    stringify: boolStringify
};
const falseTag = {
    identify: value => value === false,
    default: true,
    tag: 'tag:yaml.org,2002:bool',
    test: /^(?:N|n|[Nn]o|NO|[Ff]alse|FALSE|[Oo]ff|OFF)$/,
    resolve: () => new Scalar.Scalar(false),
    stringify: boolStringify
};

exports.falseTag = falseTag;
exports.trueTag = trueTag;


/***/ }),

/***/ 518:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);
var stringifyNumber = __nccwpck_require__(1569);

const floatNaN = {
    identify: value => typeof value === 'number',
    default: true,
    tag: 'tag:yaml.org,2002:float',
    test: /^(?:[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$/,
    resolve: (str) => str.slice(-3).toLowerCase() === 'nan'
        ? NaN
        : str[0] === '-'
            ? Number.NEGATIVE_INFINITY
            : Number.POSITIVE_INFINITY,
    stringify: stringifyNumber.stringifyNumber
};
const floatExp = {
    identify: value => typeof value === 'number',
    default: true,
    tag: 'tag:yaml.org,2002:float',
    format: 'EXP',
    test: /^[-+]?(?:[0-9][0-9_]*)?(?:\.[0-9_]*)?[eE][-+]?[0-9]+$/,
    resolve: (str) => parseFloat(str.replace(/_/g, '')),
    stringify(node) {
        const num = Number(node.value);
        return isFinite(num) ? num.toExponential() : stringifyNumber.stringifyNumber(node);
    }
};
const float = {
    identify: value => typeof value === 'number',
    default: true,
    tag: 'tag:yaml.org,2002:float',
    test: /^[-+]?(?:[0-9][0-9_]*)?\.[0-9_]*$/,
    resolve(str) {
        const node = new Scalar.Scalar(parseFloat(str.replace(/_/g, '')));
        const dot = str.indexOf('.');
        if (dot !== -1) {
            const f = str.substring(dot + 1).replace(/_/g, '');
            if (f[f.length - 1] === '0')
                node.minFractionDigits = f.length;
        }
        return node;
    },
    stringify: stringifyNumber.stringifyNumber
};

exports.float = float;
exports.floatExp = floatExp;
exports.floatNaN = floatNaN;


/***/ }),

/***/ 7113:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var stringifyNumber = __nccwpck_require__(1569);

const intIdentify = (value) => typeof value === 'bigint' || Number.isInteger(value);
function intResolve(str, offset, radix, { intAsBigInt }) {
    const sign = str[0];
    if (sign === '-' || sign === '+')
        offset += 1;
    str = str.substring(offset).replace(/_/g, '');
    if (intAsBigInt) {
        switch (radix) {
            case 2:
                str = `0b${str}`;
                break;
            case 8:
                str = `0o${str}`;
                break;
            case 16:
                str = `0x${str}`;
                break;
        }
        const n = BigInt(str);
        return sign === '-' ? BigInt(-1) * n : n;
    }
    const n = parseInt(str, radix);
    return sign === '-' ? -1 * n : n;
}
function intStringify(node, radix, prefix) {
    const { value } = node;
    if (intIdentify(value)) {
        const str = value.toString(radix);
        return value < 0 ? '-' + prefix + str.substr(1) : prefix + str;
    }
    return stringifyNumber.stringifyNumber(node);
}
const intBin = {
    identify: intIdentify,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'BIN',
    test: /^[-+]?0b[0-1_]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 2, 2, opt),
    stringify: node => intStringify(node, 2, '0b')
};
const intOct = {
    identify: intIdentify,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'OCT',
    test: /^[-+]?0[0-7_]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 1, 8, opt),
    stringify: node => intStringify(node, 8, '0')
};
const int = {
    identify: intIdentify,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    test: /^[-+]?[0-9][0-9_]*$/,
    resolve: (str, _onError, opt) => intResolve(str, 0, 10, opt),
    stringify: stringifyNumber.stringifyNumber
};
const intHex = {
    identify: intIdentify,
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'HEX',
    test: /^[-+]?0x[0-9a-fA-F_]+$/,
    resolve: (str, _onError, opt) => intResolve(str, 2, 16, opt),
    stringify: node => intStringify(node, 16, '0x')
};

exports.int = int;
exports.intBin = intBin;
exports.intHex = intHex;
exports.intOct = intOct;


/***/ }),

/***/ 2788:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var Scalar = __nccwpck_require__(7653);

// If the value associated with a merge key is a single mapping node, each of
// its key/value pairs is inserted into the current mapping, unless the key
// already exists in it. If the value associated with the merge key is a
// sequence, then this sequence is expected to contain mapping nodes and each
// of these nodes is merged in turn according to its order in the sequence.
// Keys in mapping nodes earlier in the sequence override keys specified in
// later mapping nodes. -- http://yaml.org/type/merge.html
const MERGE_KEY = '<<';
const merge = {
    identify: value => value === MERGE_KEY ||
        (typeof value === 'symbol' && value.description === MERGE_KEY),
    default: 'key',
    tag: 'tag:yaml.org,2002:merge',
    test: /^<<$/,
    resolve: () => Object.assign(new Scalar.Scalar(Symbol(MERGE_KEY)), {
        addToJSMap: addMergeToJSMap
    }),
    stringify: () => MERGE_KEY
};
const isMergeKey = (ctx, key) => (merge.identify(key) ||
    (identity.isScalar(key) &&
        (!key.type || key.type === Scalar.Scalar.PLAIN) &&
        merge.identify(key.value))) &&
    ctx?.doc.schema.tags.some(tag => tag.tag === merge.tag && tag.default);
function addMergeToJSMap(ctx, map, value) {
    value = ctx && identity.isAlias(value) ? value.resolve(ctx.doc) : value;
    if (identity.isSeq(value))
        for (const it of value.items)
            mergeValue(ctx, map, it);
    else if (Array.isArray(value))
        for (const it of value)
            mergeValue(ctx, map, it);
    else
        mergeValue(ctx, map, value);
}
function mergeValue(ctx, map, value) {
    const source = ctx && identity.isAlias(value) ? value.resolve(ctx.doc) : value;
    if (!identity.isMap(source))
        throw new Error('Merge sources must be maps or map aliases');
    const srcMap = source.toJSON(null, ctx, Map);
    for (const [key, value] of srcMap) {
        if (map instanceof Map) {
            if (!map.has(key))
                map.set(key, value);
        }
        else if (map instanceof Set) {
            map.add(key);
        }
        else if (!Object.prototype.hasOwnProperty.call(map, key)) {
            Object.defineProperty(map, key, {
                value,
                writable: true,
                enumerable: true,
                configurable: true
            });
        }
    }
    return map;
}

exports.addMergeToJSMap = addMergeToJSMap;
exports.isMergeKey = isMergeKey;
exports.merge = merge;


/***/ }),

/***/ 8911:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var toJS = __nccwpck_require__(3339);
var YAMLMap = __nccwpck_require__(246);
var YAMLSeq = __nccwpck_require__(6367);
var pairs = __nccwpck_require__(833);

class YAMLOMap extends YAMLSeq.YAMLSeq {
    constructor() {
        super();
        this.add = YAMLMap.YAMLMap.prototype.add.bind(this);
        this.delete = YAMLMap.YAMLMap.prototype.delete.bind(this);
        this.get = YAMLMap.YAMLMap.prototype.get.bind(this);
        this.has = YAMLMap.YAMLMap.prototype.has.bind(this);
        this.set = YAMLMap.YAMLMap.prototype.set.bind(this);
        this.tag = YAMLOMap.tag;
    }
    /**
     * If `ctx` is given, the return type is actually `Map<unknown, unknown>`,
     * but TypeScript won't allow widening the signature of a child method.
     */
    toJSON(_, ctx) {
        if (!ctx)
            return super.toJSON(_);
        const map = new Map();
        if (ctx?.onCreate)
            ctx.onCreate(map);
        for (const pair of this.items) {
            let key, value;
            if (identity.isPair(pair)) {
                key = toJS.toJS(pair.key, '', ctx);
                value = toJS.toJS(pair.value, key, ctx);
            }
            else {
                key = toJS.toJS(pair, '', ctx);
            }
            if (map.has(key))
                throw new Error('Ordered maps must not include duplicate keys');
            map.set(key, value);
        }
        return map;
    }
    static from(schema, iterable, ctx) {
        const pairs$1 = pairs.createPairs(schema, iterable, ctx);
        const omap = new this();
        omap.items = pairs$1.items;
        return omap;
    }
}
YAMLOMap.tag = 'tag:yaml.org,2002:omap';
const omap = {
    collection: 'seq',
    identify: value => value instanceof Map,
    nodeClass: YAMLOMap,
    default: false,
    tag: 'tag:yaml.org,2002:omap',
    resolve(seq, onError) {
        const pairs$1 = pairs.resolvePairs(seq, onError);
        const seenKeys = [];
        for (const { key } of pairs$1.items) {
            if (identity.isScalar(key)) {
                if (seenKeys.includes(key.value)) {
                    onError(`Ordered maps must not include duplicate keys: ${key.value}`);
                }
                else {
                    seenKeys.push(key.value);
                }
            }
        }
        return Object.assign(new YAMLOMap(), pairs$1);
    },
    createNode: (schema, iterable, ctx) => YAMLOMap.from(schema, iterable, ctx)
};

exports.YAMLOMap = YAMLOMap;
exports.omap = omap;


/***/ }),

/***/ 833:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var Pair = __nccwpck_require__(5325);
var Scalar = __nccwpck_require__(7653);
var YAMLSeq = __nccwpck_require__(6367);

function resolvePairs(seq, onError) {
    if (identity.isSeq(seq)) {
        for (let i = 0; i < seq.items.length; ++i) {
            let item = seq.items[i];
            if (identity.isPair(item))
                continue;
            else if (identity.isMap(item)) {
                if (item.items.length > 1)
                    onError('Each pair must have its own sequence indicator');
                const pair = item.items[0] || new Pair.Pair(new Scalar.Scalar(null));
                if (item.commentBefore)
                    pair.key.commentBefore = pair.key.commentBefore
                        ? `${item.commentBefore}\n${pair.key.commentBefore}`
                        : item.commentBefore;
                if (item.comment) {
                    const cn = pair.value ?? pair.key;
                    cn.comment = cn.comment
                        ? `${item.comment}\n${cn.comment}`
                        : item.comment;
                }
                item = pair;
            }
            seq.items[i] = identity.isPair(item) ? item : new Pair.Pair(item);
        }
    }
    else
        onError('Expected a sequence for this tag');
    return seq;
}
function createPairs(schema, iterable, ctx) {
    const { replacer } = ctx;
    const pairs = new YAMLSeq.YAMLSeq(schema);
    pairs.tag = 'tag:yaml.org,2002:pairs';
    let i = 0;
    if (iterable && Symbol.iterator in Object(iterable))
        for (let it of iterable) {
            if (typeof replacer === 'function')
                it = replacer.call(iterable, String(i++), it);
            let key, value;
            if (Array.isArray(it)) {
                if (it.length === 2) {
                    key = it[0];
                    value = it[1];
                }
                else
                    throw new TypeError(`Expected [key, value] tuple: ${it}`);
            }
            else if (it && it instanceof Object) {
                const keys = Object.keys(it);
                if (keys.length === 1) {
                    key = keys[0];
                    value = it[key];
                }
                else {
                    throw new TypeError(`Expected tuple with one key, not ${keys.length} keys`);
                }
            }
            else {
                key = it;
            }
            pairs.items.push(Pair.createPair(key, value, ctx));
        }
    return pairs;
}
const pairs = {
    collection: 'seq',
    default: false,
    tag: 'tag:yaml.org,2002:pairs',
    resolve: resolvePairs,
    createNode: createPairs
};

exports.createPairs = createPairs;
exports.pairs = pairs;
exports.resolvePairs = resolvePairs;


/***/ }),

/***/ 7177:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var map = __nccwpck_require__(5787);
var _null = __nccwpck_require__(9296);
var seq = __nccwpck_require__(2026);
var string = __nccwpck_require__(9984);
var binary = __nccwpck_require__(4035);
var bool = __nccwpck_require__(9502);
var float = __nccwpck_require__(518);
var int = __nccwpck_require__(7113);
var merge = __nccwpck_require__(2788);
var omap = __nccwpck_require__(8911);
var pairs = __nccwpck_require__(833);
var set = __nccwpck_require__(7656);
var timestamp = __nccwpck_require__(6320);

const schema = [
    map.map,
    seq.seq,
    string.string,
    _null.nullTag,
    bool.trueTag,
    bool.falseTag,
    int.intBin,
    int.intOct,
    int.int,
    int.intHex,
    float.floatNaN,
    float.floatExp,
    float.float,
    binary.binary,
    merge.merge,
    omap.omap,
    pairs.pairs,
    set.set,
    timestamp.intTime,
    timestamp.floatTime,
    timestamp.timestamp
];

exports.schema = schema;


/***/ }),

/***/ 7656:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var Pair = __nccwpck_require__(5325);
var YAMLMap = __nccwpck_require__(246);

class YAMLSet extends YAMLMap.YAMLMap {
    constructor(schema) {
        super(schema);
        this.tag = YAMLSet.tag;
    }
    add(key) {
        let pair;
        if (identity.isPair(key))
            pair = key;
        else if (key &&
            typeof key === 'object' &&
            'key' in key &&
            'value' in key &&
            key.value === null)
            pair = new Pair.Pair(key.key, null);
        else
            pair = new Pair.Pair(key, null);
        const prev = YAMLMap.findPair(this.items, pair.key);
        if (!prev)
            this.items.push(pair);
    }
    /**
     * If `keepPair` is `true`, returns the Pair matching `key`.
     * Otherwise, returns the value of that Pair's key.
     */
    get(key, keepPair) {
        const pair = YAMLMap.findPair(this.items, key);
        return !keepPair && identity.isPair(pair)
            ? identity.isScalar(pair.key)
                ? pair.key.value
                : pair.key
            : pair;
    }
    set(key, value) {
        if (typeof value !== 'boolean')
            throw new Error(`Expected boolean value for set(key, value) in a YAML set, not ${typeof value}`);
        const prev = YAMLMap.findPair(this.items, key);
        if (prev && !value) {
            this.items.splice(this.items.indexOf(prev), 1);
        }
        else if (!prev && value) {
            this.items.push(new Pair.Pair(key));
        }
    }
    toJSON(_, ctx) {
        return super.toJSON(_, ctx, Set);
    }
    toString(ctx, onComment, onChompKeep) {
        if (!ctx)
            return JSON.stringify(this);
        if (this.hasAllNullValues(true))
            return super.toString(Object.assign({}, ctx, { allNullValues: true }), onComment, onChompKeep);
        else
            throw new Error('Set items must all have null values');
    }
    static from(schema, iterable, ctx) {
        const { replacer } = ctx;
        const set = new this(schema);
        if (iterable && Symbol.iterator in Object(iterable))
            for (let value of iterable) {
                if (typeof replacer === 'function')
                    value = replacer.call(iterable, value, value);
                set.items.push(Pair.createPair(value, null, ctx));
            }
        return set;
    }
}
YAMLSet.tag = 'tag:yaml.org,2002:set';
const set = {
    collection: 'map',
    identify: value => value instanceof Set,
    nodeClass: YAMLSet,
    default: false,
    tag: 'tag:yaml.org,2002:set',
    createNode: (schema, iterable, ctx) => YAMLSet.from(schema, iterable, ctx),
    resolve(map, onError) {
        if (identity.isMap(map)) {
            if (map.hasAllNullValues(true))
                return Object.assign(new YAMLSet(), map);
            else
                onError('Set items must all have null values');
        }
        else
            onError('Expected a mapping for this tag');
        return map;
    }
};

exports.YAMLSet = YAMLSet;
exports.set = set;


/***/ }),

/***/ 6320:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var stringifyNumber = __nccwpck_require__(1569);

/** Internal types handle bigint as number, because TS can't figure it out. */
function parseSexagesimal(str, asBigInt) {
    const sign = str[0];
    const parts = sign === '-' || sign === '+' ? str.substring(1) : str;
    const num = (n) => asBigInt ? BigInt(n) : Number(n);
    const res = parts
        .replace(/_/g, '')
        .split(':')
        .reduce((res, p) => res * num(60) + num(p), num(0));
    return (sign === '-' ? num(-1) * res : res);
}
/**
 * hhhh:mm:ss.sss
 *
 * Internal types handle bigint as number, because TS can't figure it out.
 */
function stringifySexagesimal(node) {
    let { value } = node;
    let num = (n) => n;
    if (typeof value === 'bigint')
        num = n => BigInt(n);
    else if (isNaN(value) || !isFinite(value))
        return stringifyNumber.stringifyNumber(node);
    let sign = '';
    if (value < 0) {
        sign = '-';
        value *= num(-1);
    }
    const _60 = num(60);
    const parts = [value % _60]; // seconds, including ms
    if (value < 60) {
        parts.unshift(0); // at least one : is required
    }
    else {
        value = (value - parts[0]) / _60;
        parts.unshift(value % _60); // minutes
        if (value >= 60) {
            value = (value - parts[0]) / _60;
            parts.unshift(value); // hours
        }
    }
    return (sign +
        parts
            .map(n => String(n).padStart(2, '0'))
            .join(':')
            .replace(/000000\d*$/, '') // % 60 may introduce error
    );
}
const intTime = {
    identify: value => typeof value === 'bigint' || Number.isInteger(value),
    default: true,
    tag: 'tag:yaml.org,2002:int',
    format: 'TIME',
    test: /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+$/,
    resolve: (str, _onError, { intAsBigInt }) => parseSexagesimal(str, intAsBigInt),
    stringify: stringifySexagesimal
};
const floatTime = {
    identify: value => typeof value === 'number',
    default: true,
    tag: 'tag:yaml.org,2002:float',
    format: 'TIME',
    test: /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*$/,
    resolve: str => parseSexagesimal(str, false),
    stringify: stringifySexagesimal
};
const timestamp = {
    identify: value => value instanceof Date,
    default: true,
    tag: 'tag:yaml.org,2002:timestamp',
    // If the time zone is omitted, the timestamp is assumed to be specified in UTC. The time part
    // may be omitted altogether, resulting in a date format. In such a case, the time part is
    // assumed to be 00:00:00Z (start of day, UTC).
    test: RegExp('^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})' + // YYYY-Mm-Dd
        '(?:' + // time is optional
        '(?:t|T|[ \\t]+)' + // t | T | whitespace
        '([0-9]{1,2}):([0-9]{1,2}):([0-9]{1,2}(\\.[0-9]+)?)' + // Hh:Mm:Ss(.ss)?
        '(?:[ \\t]*(Z|[-+][012]?[0-9](?::[0-9]{2})?))?' + // Z | +5 | -03:30
        ')?$'),
    resolve(str) {
        const match = str.match(timestamp.test);
        if (!match)
            throw new Error('!!timestamp expects a date, starting with yyyy-mm-dd');
        const [, year, month, day, hour, minute, second] = match.map(Number);
        const millisec = match[7] ? Number((match[7] + '00').substr(1, 3)) : 0;
        let date = Date.UTC(year, month - 1, day, hour || 0, minute || 0, second || 0, millisec);
        const tz = match[8];
        if (tz && tz !== 'Z') {
            let d = parseSexagesimal(tz, false);
            if (Math.abs(d) < 30)
                d *= 60;
            date -= 60000 * d;
        }
        return new Date(date);
    },
    stringify: ({ value }) => value?.toISOString().replace(/(T00:00:00)?\.000Z$/, '') ?? ''
};

exports.floatTime = floatTime;
exports.intTime = intTime;
exports.timestamp = timestamp;


/***/ }),

/***/ 3355:
/***/ ((__unused_webpack_module, exports) => {



const FOLD_FLOW = 'flow';
const FOLD_BLOCK = 'block';
const FOLD_QUOTED = 'quoted';
/**
 * Tries to keep input at up to `lineWidth` characters, splitting only on spaces
 * not followed by newlines or spaces unless `mode` is `'quoted'`. Lines are
 * terminated with `\n` and started with `indent`.
 */
function foldFlowLines(text, indent, mode = 'flow', { indentAtStart, lineWidth = 80, minContentWidth = 20, onFold, onOverflow } = {}) {
    if (!lineWidth || lineWidth < 0)
        return text;
    if (lineWidth < minContentWidth)
        minContentWidth = 0;
    const endStep = Math.max(1 + minContentWidth, 1 + lineWidth - indent.length);
    if (text.length <= endStep)
        return text;
    const folds = [];
    const escapedFolds = {};
    let end = lineWidth - indent.length;
    if (typeof indentAtStart === 'number') {
        if (indentAtStart > lineWidth - Math.max(2, minContentWidth))
            folds.push(0);
        else
            end = lineWidth - indentAtStart;
    }
    let split = undefined;
    let prev = undefined;
    let overflow = false;
    let i = -1;
    let escStart = -1;
    let escEnd = -1;
    if (mode === FOLD_BLOCK) {
        i = consumeMoreIndentedLines(text, i, indent.length);
        if (i !== -1)
            end = i + endStep;
    }
    for (let ch; (ch = text[(i += 1)]);) {
        if (mode === FOLD_QUOTED && ch === '\\') {
            escStart = i;
            switch (text[i + 1]) {
                case 'x':
                    i += 3;
                    break;
                case 'u':
                    i += 5;
                    break;
                case 'U':
                    i += 9;
                    break;
                default:
                    i += 1;
            }
            escEnd = i;
        }
        if (ch === '\n') {
            if (mode === FOLD_BLOCK)
                i = consumeMoreIndentedLines(text, i, indent.length);
            end = i + indent.length + endStep;
            split = undefined;
        }
        else {
            if (ch === ' ' &&
                prev &&
                prev !== ' ' &&
                prev !== '\n' &&
                prev !== '\t') {
                // space surrounded by non-space can be replaced with newline + indent
                const next = text[i + 1];
                if (next && next !== ' ' && next !== '\n' && next !== '\t')
                    split = i;
            }
            if (i >= end) {
                if (split) {
                    folds.push(split);
                    end = split + endStep;
                    split = undefined;
                }
                else if (mode === FOLD_QUOTED) {
                    // white-space collected at end may stretch past lineWidth
                    while (prev === ' ' || prev === '\t') {
                        prev = ch;
                        ch = text[(i += 1)];
                        overflow = true;
                    }
                    // Account for newline escape, but don't break preceding escape
                    const j = i > escEnd + 1 ? i - 2 : escStart - 1;
                    // Bail out if lineWidth & minContentWidth are shorter than an escape string
                    if (escapedFolds[j])
                        return text;
                    folds.push(j);
                    escapedFolds[j] = true;
                    end = j + endStep;
                    split = undefined;
                }
                else {
                    overflow = true;
                }
            }
        }
        prev = ch;
    }
    if (overflow && onOverflow)
        onOverflow();
    if (folds.length === 0)
        return text;
    if (onFold)
        onFold();
    let res = text.slice(0, folds[0]);
    for (let i = 0; i < folds.length; ++i) {
        const fold = folds[i];
        const end = folds[i + 1] || text.length;
        if (fold === 0)
            res = `\n${indent}${text.slice(0, end)}`;
        else {
            if (mode === FOLD_QUOTED && escapedFolds[fold])
                res += `${text[fold]}\\`;
            res += `\n${indent}${text.slice(fold + 1, end)}`;
        }
    }
    return res;
}
/**
 * Presumes `i + 1` is at the start of a line
 * @returns index of last newline in more-indented block
 */
function consumeMoreIndentedLines(text, i, indent) {
    let end = i;
    let start = i + 1;
    let ch = text[start];
    while (ch === ' ' || ch === '\t') {
        if (i < start + indent) {
            ch = text[++i];
        }
        else {
            do {
                ch = text[++i];
            } while (ch && ch !== '\n');
            end = i;
            start = i + 1;
            ch = text[start];
        }
    }
    return end;
}

exports.FOLD_BLOCK = FOLD_BLOCK;
exports.FOLD_FLOW = FOLD_FLOW;
exports.FOLD_QUOTED = FOLD_QUOTED;
exports.foldFlowLines = foldFlowLines;


/***/ }),

/***/ 1108:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var anchors = __nccwpck_require__(7756);
var identity = __nccwpck_require__(695);
var stringifyComment = __nccwpck_require__(7607);
var stringifyString = __nccwpck_require__(5597);

function createStringifyContext(doc, options) {
    const opt = Object.assign({
        blockQuote: true,
        commentString: stringifyComment.stringifyComment,
        defaultKeyType: null,
        defaultStringType: 'PLAIN',
        directives: null,
        doubleQuotedAsJSON: false,
        doubleQuotedMinMultiLineLength: 40,
        falseStr: 'false',
        flowCollectionPadding: true,
        indentSeq: true,
        lineWidth: 80,
        minContentWidth: 20,
        nullStr: 'null',
        simpleKeys: false,
        singleQuote: null,
        trueStr: 'true',
        verifyAliasOrder: true
    }, doc.schema.toStringOptions, options);
    let inFlow;
    switch (opt.collectionStyle) {
        case 'block':
            inFlow = false;
            break;
        case 'flow':
            inFlow = true;
            break;
        default:
            inFlow = null;
    }
    return {
        anchors: new Set(),
        doc,
        flowCollectionPadding: opt.flowCollectionPadding ? ' ' : '',
        indent: '',
        indentStep: typeof opt.indent === 'number' ? ' '.repeat(opt.indent) : '  ',
        inFlow,
        options: opt
    };
}
function getTagObject(tags, item) {
    if (item.tag) {
        const match = tags.filter(t => t.tag === item.tag);
        if (match.length > 0)
            return match.find(t => t.format === item.format) ?? match[0];
    }
    let tagObj = undefined;
    let obj;
    if (identity.isScalar(item)) {
        obj = item.value;
        let match = tags.filter(t => t.identify?.(obj));
        if (match.length > 1) {
            const testMatch = match.filter(t => t.test);
            if (testMatch.length > 0)
                match = testMatch;
        }
        tagObj =
            match.find(t => t.format === item.format) ?? match.find(t => !t.format);
    }
    else {
        obj = item;
        tagObj = tags.find(t => t.nodeClass && obj instanceof t.nodeClass);
    }
    if (!tagObj) {
        const name = obj?.constructor?.name ?? (obj === null ? 'null' : typeof obj);
        throw new Error(`Tag not resolved for ${name} value`);
    }
    return tagObj;
}
// needs to be called before value stringifier to allow for circular anchor refs
function stringifyProps(node, tagObj, { anchors: anchors$1, doc }) {
    if (!doc.directives)
        return '';
    const props = [];
    const anchor = (identity.isScalar(node) || identity.isCollection(node)) && node.anchor;
    if (anchor && anchors.anchorIsValid(anchor)) {
        anchors$1.add(anchor);
        props.push(`&${anchor}`);
    }
    const tag = node.tag ?? (tagObj.default ? null : tagObj.tag);
    if (tag)
        props.push(doc.directives.tagString(tag));
    return props.join(' ');
}
function stringify(item, ctx, onComment, onChompKeep) {
    if (identity.isPair(item))
        return item.toString(ctx, onComment, onChompKeep);
    if (identity.isAlias(item)) {
        if (ctx.doc.directives)
            return item.toString(ctx);
        if (ctx.resolvedAliases?.has(item)) {
            throw new TypeError(`Cannot stringify circular structure without alias nodes`);
        }
        else {
            if (ctx.resolvedAliases)
                ctx.resolvedAliases.add(item);
            else
                ctx.resolvedAliases = new Set([item]);
            item = item.resolve(ctx.doc);
        }
    }
    let tagObj = undefined;
    const node = identity.isNode(item)
        ? item
        : ctx.doc.createNode(item, { onTagObj: o => (tagObj = o) });
    tagObj ?? (tagObj = getTagObject(ctx.doc.schema.tags, node));
    const props = stringifyProps(node, tagObj, ctx);
    if (props.length > 0)
        ctx.indentAtStart = (ctx.indentAtStart ?? 0) + props.length + 1;
    const str = typeof tagObj.stringify === 'function'
        ? tagObj.stringify(node, ctx, onComment, onChompKeep)
        : identity.isScalar(node)
            ? stringifyString.stringifyString(node, ctx, onComment, onChompKeep)
            : node.toString(ctx, onComment, onChompKeep);
    if (!props)
        return str;
    return identity.isScalar(node) || str[0] === '{' || str[0] === '['
        ? `${props} ${str}`
        : `${props}\n${ctx.indent}${str}`;
}

exports.createStringifyContext = createStringifyContext;
exports.stringify = stringify;


/***/ }),

/***/ 1116:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var stringify = __nccwpck_require__(1108);
var stringifyComment = __nccwpck_require__(7607);

function stringifyCollection(collection, ctx, options) {
    const flow = ctx.inFlow ?? collection.flow;
    const stringify = flow ? stringifyFlowCollection : stringifyBlockCollection;
    return stringify(collection, ctx, options);
}
function stringifyBlockCollection({ comment, items }, ctx, { blockItemPrefix, flowChars, itemIndent, onChompKeep, onComment }) {
    const { indent, options: { commentString } } = ctx;
    const itemCtx = Object.assign({}, ctx, { indent: itemIndent, type: null });
    let chompKeep = false; // flag for the preceding node's status
    const lines = [];
    for (let i = 0; i < items.length; ++i) {
        const item = items[i];
        let comment = null;
        if (identity.isNode(item)) {
            if (!chompKeep && item.spaceBefore)
                lines.push('');
            addCommentBefore(ctx, lines, item.commentBefore, chompKeep);
            if (item.comment)
                comment = item.comment;
        }
        else if (identity.isPair(item)) {
            const ik = identity.isNode(item.key) ? item.key : null;
            if (ik) {
                if (!chompKeep && ik.spaceBefore)
                    lines.push('');
                addCommentBefore(ctx, lines, ik.commentBefore, chompKeep);
            }
        }
        chompKeep = false;
        let str = stringify.stringify(item, itemCtx, () => (comment = null), () => (chompKeep = true));
        if (comment)
            str += stringifyComment.lineComment(str, itemIndent, commentString(comment));
        if (chompKeep && comment)
            chompKeep = false;
        lines.push(blockItemPrefix + str);
    }
    let str;
    if (lines.length === 0) {
        str = flowChars.start + flowChars.end;
    }
    else {
        str = lines[0];
        for (let i = 1; i < lines.length; ++i) {
            const line = lines[i];
            str += line ? `\n${indent}${line}` : '\n';
        }
    }
    if (comment) {
        str += '\n' + stringifyComment.indentComment(commentString(comment), indent);
        if (onComment)
            onComment();
    }
    else if (chompKeep && onChompKeep)
        onChompKeep();
    return str;
}
function stringifyFlowCollection({ items }, ctx, { flowChars, itemIndent }) {
    const { indent, indentStep, flowCollectionPadding: fcPadding, options: { commentString } } = ctx;
    itemIndent += indentStep;
    const itemCtx = Object.assign({}, ctx, {
        indent: itemIndent,
        inFlow: true,
        type: null
    });
    let reqNewline = false;
    let linesAtValue = 0;
    const lines = [];
    for (let i = 0; i < items.length; ++i) {
        const item = items[i];
        let comment = null;
        if (identity.isNode(item)) {
            if (item.spaceBefore)
                lines.push('');
            addCommentBefore(ctx, lines, item.commentBefore, false);
            if (item.comment)
                comment = item.comment;
        }
        else if (identity.isPair(item)) {
            const ik = identity.isNode(item.key) ? item.key : null;
            if (ik) {
                if (ik.spaceBefore)
                    lines.push('');
                addCommentBefore(ctx, lines, ik.commentBefore, false);
                if (ik.comment)
                    reqNewline = true;
            }
            const iv = identity.isNode(item.value) ? item.value : null;
            if (iv) {
                if (iv.comment)
                    comment = iv.comment;
                if (iv.commentBefore)
                    reqNewline = true;
            }
            else if (item.value == null && ik?.comment) {
                comment = ik.comment;
            }
        }
        if (comment)
            reqNewline = true;
        let str = stringify.stringify(item, itemCtx, () => (comment = null));
        if (i < items.length - 1)
            str += ',';
        if (comment)
            str += stringifyComment.lineComment(str, itemIndent, commentString(comment));
        if (!reqNewline && (lines.length > linesAtValue || str.includes('\n')))
            reqNewline = true;
        lines.push(str);
        linesAtValue = lines.length;
    }
    const { start, end } = flowChars;
    if (lines.length === 0) {
        return start + end;
    }
    else {
        if (!reqNewline) {
            const len = lines.reduce((sum, line) => sum + line.length + 2, 2);
            reqNewline = ctx.options.lineWidth > 0 && len > ctx.options.lineWidth;
        }
        if (reqNewline) {
            let str = start;
            for (const line of lines)
                str += line ? `\n${indentStep}${indent}${line}` : '\n';
            return `${str}\n${indent}${end}`;
        }
        else {
            return `${start}${fcPadding}${lines.join(' ')}${fcPadding}${end}`;
        }
    }
}
function addCommentBefore({ indent, options: { commentString } }, lines, comment, chompKeep) {
    if (comment && chompKeep)
        comment = comment.replace(/^\n+/, '');
    if (comment) {
        const ic = stringifyComment.indentComment(commentString(comment), indent);
        lines.push(ic.trimStart()); // Avoid double indent on first line
    }
}

exports.stringifyCollection = stringifyCollection;


/***/ }),

/***/ 7607:
/***/ ((__unused_webpack_module, exports) => {



/**
 * Stringifies a comment.
 *
 * Empty comment lines are left empty,
 * lines consisting of a single space are replaced by `#`,
 * and all other lines are prefixed with a `#`.
 */
const stringifyComment = (str) => str.replace(/^(?!$)(?: $)?/gm, '#');
function indentComment(comment, indent) {
    if (/^\n+$/.test(comment))
        return comment.substring(1);
    return indent ? comment.replace(/^(?! *$)/gm, indent) : comment;
}
const lineComment = (str, indent, comment) => str.endsWith('\n')
    ? indentComment(comment, indent)
    : comment.includes('\n')
        ? '\n' + indentComment(comment, indent)
        : (str.endsWith(' ') ? '' : ' ') + comment;

exports.indentComment = indentComment;
exports.lineComment = lineComment;
exports.stringifyComment = stringifyComment;


/***/ }),

/***/ 5661:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var stringify = __nccwpck_require__(1108);
var stringifyComment = __nccwpck_require__(7607);

function stringifyDocument(doc, options) {
    const lines = [];
    let hasDirectives = options.directives === true;
    if (options.directives !== false && doc.directives) {
        const dir = doc.directives.toString(doc);
        if (dir) {
            lines.push(dir);
            hasDirectives = true;
        }
        else if (doc.directives.docStart)
            hasDirectives = true;
    }
    if (hasDirectives)
        lines.push('---');
    const ctx = stringify.createStringifyContext(doc, options);
    const { commentString } = ctx.options;
    if (doc.commentBefore) {
        if (lines.length !== 1)
            lines.unshift('');
        const cs = commentString(doc.commentBefore);
        lines.unshift(stringifyComment.indentComment(cs, ''));
    }
    let chompKeep = false;
    let contentComment = null;
    if (doc.contents) {
        if (identity.isNode(doc.contents)) {
            if (doc.contents.spaceBefore && hasDirectives)
                lines.push('');
            if (doc.contents.commentBefore) {
                const cs = commentString(doc.contents.commentBefore);
                lines.push(stringifyComment.indentComment(cs, ''));
            }
            // top-level block scalars need to be indented if followed by a comment
            ctx.forceBlockIndent = !!doc.comment;
            contentComment = doc.contents.comment;
        }
        const onChompKeep = contentComment ? undefined : () => (chompKeep = true);
        let body = stringify.stringify(doc.contents, ctx, () => (contentComment = null), onChompKeep);
        if (contentComment)
            body += stringifyComment.lineComment(body, '', commentString(contentComment));
        if ((body[0] === '|' || body[0] === '>') &&
            lines[lines.length - 1] === '---') {
            // Top-level block scalars with a preceding doc marker ought to use the
            // same line for their header.
            lines[lines.length - 1] = `--- ${body}`;
        }
        else
            lines.push(body);
    }
    else {
        lines.push(stringify.stringify(doc.contents, ctx));
    }
    if (doc.directives?.docEnd) {
        if (doc.comment) {
            const cs = commentString(doc.comment);
            if (cs.includes('\n')) {
                lines.push('...');
                lines.push(stringifyComment.indentComment(cs, ''));
            }
            else {
                lines.push(`... ${cs}`);
            }
        }
        else {
            lines.push('...');
        }
    }
    else {
        let dc = doc.comment;
        if (dc && chompKeep)
            dc = dc.replace(/^\n+/, '');
        if (dc) {
            if ((!chompKeep || contentComment) && lines[lines.length - 1] !== '')
                lines.push('');
            lines.push(stringifyComment.indentComment(commentString(dc), ''));
        }
    }
    return lines.join('\n') + '\n';
}

exports.stringifyDocument = stringifyDocument;


/***/ }),

/***/ 1569:
/***/ ((__unused_webpack_module, exports) => {



function stringifyNumber({ format, minFractionDigits, tag, value }) {
    if (typeof value === 'bigint')
        return String(value);
    const num = typeof value === 'number' ? value : Number(value);
    if (!isFinite(num))
        return isNaN(num) ? '.nan' : num < 0 ? '-.inf' : '.inf';
    let n = Object.is(value, -0) ? '-0' : JSON.stringify(value);
    if (!format &&
        minFractionDigits &&
        (!tag || tag === 'tag:yaml.org,2002:float') &&
        /^\d/.test(n)) {
        let i = n.indexOf('.');
        if (i < 0) {
            i = n.length;
            n += '.';
        }
        let d = minFractionDigits - (n.length - i - 1);
        while (d-- > 0)
            n += '0';
    }
    return n;
}

exports.stringifyNumber = stringifyNumber;


/***/ }),

/***/ 6708:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);
var Scalar = __nccwpck_require__(7653);
var stringify = __nccwpck_require__(1108);
var stringifyComment = __nccwpck_require__(7607);

function stringifyPair({ key, value }, ctx, onComment, onChompKeep) {
    const { allNullValues, doc, indent, indentStep, options: { commentString, indentSeq, simpleKeys } } = ctx;
    let keyComment = (identity.isNode(key) && key.comment) || null;
    if (simpleKeys) {
        if (keyComment) {
            throw new Error('With simple keys, key nodes cannot have comments');
        }
        if (identity.isCollection(key) || (!identity.isNode(key) && typeof key === 'object')) {
            const msg = 'With simple keys, collection cannot be used as a key value';
            throw new Error(msg);
        }
    }
    let explicitKey = !simpleKeys &&
        (!key ||
            (keyComment && value == null && !ctx.inFlow) ||
            identity.isCollection(key) ||
            (identity.isScalar(key)
                ? key.type === Scalar.Scalar.BLOCK_FOLDED || key.type === Scalar.Scalar.BLOCK_LITERAL
                : typeof key === 'object'));
    ctx = Object.assign({}, ctx, {
        allNullValues: false,
        implicitKey: !explicitKey && (simpleKeys || !allNullValues),
        indent: indent + indentStep
    });
    let keyCommentDone = false;
    let chompKeep = false;
    let str = stringify.stringify(key, ctx, () => (keyCommentDone = true), () => (chompKeep = true));
    if (!explicitKey && !ctx.inFlow && str.length > 1024) {
        if (simpleKeys)
            throw new Error('With simple keys, single line scalar must not span more than 1024 characters');
        explicitKey = true;
    }
    if (ctx.inFlow) {
        if (allNullValues || value == null) {
            if (keyCommentDone && onComment)
                onComment();
            return str === '' ? '?' : explicitKey ? `? ${str}` : str;
        }
    }
    else if ((allNullValues && !simpleKeys) || (value == null && explicitKey)) {
        str = `? ${str}`;
        if (keyComment && !keyCommentDone) {
            str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
        }
        else if (chompKeep && onChompKeep)
            onChompKeep();
        return str;
    }
    if (keyCommentDone)
        keyComment = null;
    if (explicitKey) {
        if (keyComment)
            str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
        str = `? ${str}\n${indent}:`;
    }
    else {
        str = `${str}:`;
        if (keyComment)
            str += stringifyComment.lineComment(str, ctx.indent, commentString(keyComment));
    }
    let vsb, vcb, valueComment;
    if (identity.isNode(value)) {
        vsb = !!value.spaceBefore;
        vcb = value.commentBefore;
        valueComment = value.comment;
    }
    else {
        vsb = false;
        vcb = null;
        valueComment = null;
        if (value && typeof value === 'object')
            value = doc.createNode(value);
    }
    ctx.implicitKey = false;
    if (!explicitKey && !keyComment && identity.isScalar(value))
        ctx.indentAtStart = str.length + 1;
    chompKeep = false;
    if (!indentSeq &&
        indentStep.length >= 2 &&
        !ctx.inFlow &&
        !explicitKey &&
        identity.isSeq(value) &&
        !value.flow &&
        !value.tag &&
        !value.anchor) {
        // If indentSeq === false, consider '- ' as part of indentation where possible
        ctx.indent = ctx.indent.substring(2);
    }
    let valueCommentDone = false;
    const valueStr = stringify.stringify(value, ctx, () => (valueCommentDone = true), () => (chompKeep = true));
    let ws = ' ';
    if (keyComment || vsb || vcb) {
        ws = vsb ? '\n' : '';
        if (vcb) {
            const cs = commentString(vcb);
            ws += `\n${stringifyComment.indentComment(cs, ctx.indent)}`;
        }
        if (valueStr === '' && !ctx.inFlow) {
            if (ws === '\n' && valueComment)
                ws = '\n\n';
        }
        else {
            ws += `\n${ctx.indent}`;
        }
    }
    else if (!explicitKey && identity.isCollection(value)) {
        const vs0 = valueStr[0];
        const nl0 = valueStr.indexOf('\n');
        const hasNewline = nl0 !== -1;
        const flow = ctx.inFlow ?? value.flow ?? value.items.length === 0;
        if (hasNewline || !flow) {
            let hasPropsLine = false;
            if (hasNewline && (vs0 === '&' || vs0 === '!')) {
                let sp0 = valueStr.indexOf(' ');
                if (vs0 === '&' &&
                    sp0 !== -1 &&
                    sp0 < nl0 &&
                    valueStr[sp0 + 1] === '!') {
                    sp0 = valueStr.indexOf(' ', sp0 + 1);
                }
                if (sp0 === -1 || nl0 < sp0)
                    hasPropsLine = true;
            }
            if (!hasPropsLine)
                ws = `\n${ctx.indent}`;
        }
    }
    else if (valueStr === '' || valueStr[0] === '\n') {
        ws = '';
    }
    str += ws + valueStr;
    if (ctx.inFlow) {
        if (valueCommentDone && onComment)
            onComment();
    }
    else if (valueComment && !valueCommentDone) {
        str += stringifyComment.lineComment(str, ctx.indent, commentString(valueComment));
    }
    else if (chompKeep && onChompKeep) {
        onChompKeep();
    }
    return str;
}

exports.stringifyPair = stringifyPair;


/***/ }),

/***/ 5597:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var Scalar = __nccwpck_require__(7653);
var foldFlowLines = __nccwpck_require__(3355);

const getFoldOptions = (ctx, isBlock) => ({
    indentAtStart: isBlock ? ctx.indent.length : ctx.indentAtStart,
    lineWidth: ctx.options.lineWidth,
    minContentWidth: ctx.options.minContentWidth
});
// Also checks for lines starting with %, as parsing the output as YAML 1.1 will
// presume that's starting a new document.
const containsDocumentMarker = (str) => /^(%|---|\.\.\.)/m.test(str);
function lineLengthOverLimit(str, lineWidth, indentLength) {
    if (!lineWidth || lineWidth < 0)
        return false;
    const limit = lineWidth - indentLength;
    const strLen = str.length;
    if (strLen <= limit)
        return false;
    for (let i = 0, start = 0; i < strLen; ++i) {
        if (str[i] === '\n') {
            if (i - start > limit)
                return true;
            start = i + 1;
            if (strLen - start <= limit)
                return false;
        }
    }
    return true;
}
function doubleQuotedString(value, ctx) {
    const json = JSON.stringify(value);
    if (ctx.options.doubleQuotedAsJSON)
        return json;
    const { implicitKey } = ctx;
    const minMultiLineLength = ctx.options.doubleQuotedMinMultiLineLength;
    const indent = ctx.indent || (containsDocumentMarker(value) ? '  ' : '');
    let str = '';
    let start = 0;
    for (let i = 0, ch = json[i]; ch; ch = json[++i]) {
        if (ch === ' ' && json[i + 1] === '\\' && json[i + 2] === 'n') {
            // space before newline needs to be escaped to not be folded
            str += json.slice(start, i) + '\\ ';
            i += 1;
            start = i;
            ch = '\\';
        }
        if (ch === '\\')
            switch (json[i + 1]) {
                case 'u':
                    {
                        str += json.slice(start, i);
                        const code = json.substr(i + 2, 4);
                        switch (code) {
                            case '0000':
                                str += '\\0';
                                break;
                            case '0007':
                                str += '\\a';
                                break;
                            case '000b':
                                str += '\\v';
                                break;
                            case '001b':
                                str += '\\e';
                                break;
                            case '0085':
                                str += '\\N';
                                break;
                            case '00a0':
                                str += '\\_';
                                break;
                            case '2028':
                                str += '\\L';
                                break;
                            case '2029':
                                str += '\\P';
                                break;
                            default:
                                if (code.substr(0, 2) === '00')
                                    str += '\\x' + code.substr(2);
                                else
                                    str += json.substr(i, 6);
                        }
                        i += 5;
                        start = i + 1;
                    }
                    break;
                case 'n':
                    if (implicitKey ||
                        json[i + 2] === '"' ||
                        json.length < minMultiLineLength) {
                        i += 1;
                    }
                    else {
                        // folding will eat first newline
                        str += json.slice(start, i) + '\n\n';
                        while (json[i + 2] === '\\' &&
                            json[i + 3] === 'n' &&
                            json[i + 4] !== '"') {
                            str += '\n';
                            i += 2;
                        }
                        str += indent;
                        // space after newline needs to be escaped to not be folded
                        if (json[i + 2] === ' ')
                            str += '\\';
                        i += 1;
                        start = i + 1;
                    }
                    break;
                default:
                    i += 1;
            }
    }
    str = start ? str + json.slice(start) : json;
    return implicitKey
        ? str
        : foldFlowLines.foldFlowLines(str, indent, foldFlowLines.FOLD_QUOTED, getFoldOptions(ctx, false));
}
function singleQuotedString(value, ctx) {
    if (ctx.options.singleQuote === false ||
        (ctx.implicitKey && value.includes('\n')) ||
        /[ \t]\n|\n[ \t]/.test(value) // single quoted string can't have leading or trailing whitespace around newline
    )
        return doubleQuotedString(value, ctx);
    const indent = ctx.indent || (containsDocumentMarker(value) ? '  ' : '');
    const res = "'" + value.replace(/'/g, "''").replace(/\n+/g, `$&\n${indent}`) + "'";
    return ctx.implicitKey
        ? res
        : foldFlowLines.foldFlowLines(res, indent, foldFlowLines.FOLD_FLOW, getFoldOptions(ctx, false));
}
function quotedString(value, ctx) {
    const { singleQuote } = ctx.options;
    let qs;
    if (singleQuote === false)
        qs = doubleQuotedString;
    else {
        const hasDouble = value.includes('"');
        const hasSingle = value.includes("'");
        if (hasDouble && !hasSingle)
            qs = singleQuotedString;
        else if (hasSingle && !hasDouble)
            qs = doubleQuotedString;
        else
            qs = singleQuote ? singleQuotedString : doubleQuotedString;
    }
    return qs(value, ctx);
}
// The negative lookbehind avoids a polynomial search,
// but isn't supported yet on Safari: https://caniuse.com/js-regexp-lookbehind
let blockEndNewlines;
try {
    blockEndNewlines = new RegExp('(^|(?<!\n))\n+(?!\n|$)', 'g');
}
catch {
    blockEndNewlines = /\n+(?!\n|$)/g;
}
function blockString({ comment, type, value }, ctx, onComment, onChompKeep) {
    const { blockQuote, commentString, lineWidth } = ctx.options;
    // 1. Block can't end in whitespace unless the last line is non-empty.
    // 2. Strings consisting of only whitespace are best rendered explicitly.
    if (!blockQuote || /\n[\t ]+$/.test(value)) {
        return quotedString(value, ctx);
    }
    const indent = ctx.indent ||
        (ctx.forceBlockIndent || containsDocumentMarker(value) ? '  ' : '');
    const literal = blockQuote === 'literal'
        ? true
        : blockQuote === 'folded' || type === Scalar.Scalar.BLOCK_FOLDED
            ? false
            : type === Scalar.Scalar.BLOCK_LITERAL
                ? true
                : !lineLengthOverLimit(value, lineWidth, indent.length);
    if (!value)
        return literal ? '|\n' : '>\n';
    // determine chomping from whitespace at value end
    let chomp;
    let endStart;
    for (endStart = value.length; endStart > 0; --endStart) {
        const ch = value[endStart - 1];
        if (ch !== '\n' && ch !== '\t' && ch !== ' ')
            break;
    }
    let end = value.substring(endStart);
    const endNlPos = end.indexOf('\n');
    if (endNlPos === -1) {
        chomp = '-'; // strip
    }
    else if (value === end || endNlPos !== end.length - 1) {
        chomp = '+'; // keep
        if (onChompKeep)
            onChompKeep();
    }
    else {
        chomp = ''; // clip
    }
    if (end) {
        value = value.slice(0, -end.length);
        if (end[end.length - 1] === '\n')
            end = end.slice(0, -1);
        end = end.replace(blockEndNewlines, `$&${indent}`);
    }
    // determine indent indicator from whitespace at value start
    let startWithSpace = false;
    let startEnd;
    let startNlPos = -1;
    for (startEnd = 0; startEnd < value.length; ++startEnd) {
        const ch = value[startEnd];
        if (ch === ' ')
            startWithSpace = true;
        else if (ch === '\n')
            startNlPos = startEnd;
        else
            break;
    }
    let start = value.substring(0, startNlPos < startEnd ? startNlPos + 1 : startEnd);
    if (start) {
        value = value.substring(start.length);
        start = start.replace(/\n+/g, `$&${indent}`);
    }
    const indentSize = indent ? '2' : '1'; // root is at -1
    // Leading | or > is added later
    let header = (startWithSpace ? indentSize : '') + chomp;
    if (comment) {
        header += ' ' + commentString(comment.replace(/ ?[\r\n]+/g, ' '));
        if (onComment)
            onComment();
    }
    if (!literal) {
        const foldedValue = value
            .replace(/\n+/g, '\n$&')
            .replace(/(?:^|\n)([\t ].*)(?:([\n\t ]*)\n(?![\n\t ]))?/g, '$1$2') // more-indented lines aren't folded
            //                ^ more-ind. ^ empty     ^ capture next empty lines only at end of indent
            .replace(/\n+/g, `$&${indent}`);
        let literalFallback = false;
        const foldOptions = getFoldOptions(ctx, true);
        if (blockQuote !== 'folded' && type !== Scalar.Scalar.BLOCK_FOLDED) {
            foldOptions.onOverflow = () => {
                literalFallback = true;
            };
        }
        const body = foldFlowLines.foldFlowLines(`${start}${foldedValue}${end}`, indent, foldFlowLines.FOLD_BLOCK, foldOptions);
        if (!literalFallback)
            return `>${header}\n${indent}${body}`;
    }
    value = value.replace(/\n+/g, `$&${indent}`);
    return `|${header}\n${indent}${start}${value}${end}`;
}
function plainString(item, ctx, onComment, onChompKeep) {
    const { type, value } = item;
    const { actualString, implicitKey, indent, indentStep, inFlow } = ctx;
    if ((implicitKey && value.includes('\n')) ||
        (inFlow && /[[\]{},]/.test(value))) {
        return quotedString(value, ctx);
    }
    if (/^[\n\t ,[\]{}#&*!|>'"%@`]|^[?-]$|^[?-][ \t]|[\n:][ \t]|[ \t]\n|[\n\t ]#|[\n\t :]$/.test(value)) {
        // not allowed:
        // - '-' or '?'
        // - start with an indicator character (except [?:-]) or /[?-] /
        // - '\n ', ': ' or ' \n' anywhere
        // - '#' not preceded by a non-space char
        // - end with ' ' or ':'
        return implicitKey || inFlow || !value.includes('\n')
            ? quotedString(value, ctx)
            : blockString(item, ctx, onComment, onChompKeep);
    }
    if (!implicitKey &&
        !inFlow &&
        type !== Scalar.Scalar.PLAIN &&
        value.includes('\n')) {
        // Where allowed & type not set explicitly, prefer block style for multiline strings
        return blockString(item, ctx, onComment, onChompKeep);
    }
    if (containsDocumentMarker(value)) {
        if (indent === '') {
            ctx.forceBlockIndent = true;
            return blockString(item, ctx, onComment, onChompKeep);
        }
        else if (implicitKey && indent === indentStep) {
            return quotedString(value, ctx);
        }
    }
    const str = value.replace(/\n+/g, `$&\n${indent}`);
    // Verify that output will be parsed as a string, as e.g. plain numbers and
    // booleans get parsed with those types in v1.2 (e.g. '42', 'true' & '0.9e-3'),
    // and others in v1.1.
    if (actualString) {
        const test = (tag) => tag.default && tag.tag !== 'tag:yaml.org,2002:str' && tag.test?.test(str);
        const { compat, tags } = ctx.doc.schema;
        if (tags.some(test) || compat?.some(test))
            return quotedString(value, ctx);
    }
    return implicitKey
        ? str
        : foldFlowLines.foldFlowLines(str, indent, foldFlowLines.FOLD_FLOW, getFoldOptions(ctx, false));
}
function stringifyString(item, ctx, onComment, onChompKeep) {
    const { implicitKey, inFlow } = ctx;
    const ss = typeof item.value === 'string'
        ? item
        : Object.assign({}, item, { value: String(item.value) });
    let { type } = item;
    if (type !== Scalar.Scalar.QUOTE_DOUBLE) {
        // force double quotes on control characters & unpaired surrogates
        if (/[\x00-\x08\x0b-\x1f\x7f-\x9f\u{D800}-\u{DFFF}]/u.test(ss.value))
            type = Scalar.Scalar.QUOTE_DOUBLE;
    }
    const _stringify = (_type) => {
        switch (_type) {
            case Scalar.Scalar.BLOCK_FOLDED:
            case Scalar.Scalar.BLOCK_LITERAL:
                return implicitKey || inFlow
                    ? quotedString(ss.value, ctx) // blocks are not valid inside flow containers
                    : blockString(ss, ctx, onComment, onChompKeep);
            case Scalar.Scalar.QUOTE_DOUBLE:
                return doubleQuotedString(ss.value, ctx);
            case Scalar.Scalar.QUOTE_SINGLE:
                return singleQuotedString(ss.value, ctx);
            case Scalar.Scalar.PLAIN:
                return plainString(ss, ctx, onComment, onChompKeep);
            default:
                return null;
        }
    };
    let res = _stringify(type);
    if (res === null) {
        const { defaultKeyType, defaultStringType } = ctx.options;
        const t = (implicitKey && defaultKeyType) || defaultStringType;
        res = _stringify(t);
        if (res === null)
            throw new Error(`Unsupported default string type ${t}`);
    }
    return res;
}

exports.stringifyString = stringifyString;


/***/ }),

/***/ 8604:
/***/ ((__unused_webpack_module, exports, __nccwpck_require__) => {



var identity = __nccwpck_require__(695);

const BREAK = Symbol('break visit');
const SKIP = Symbol('skip children');
const REMOVE = Symbol('remove node');
/**
 * Apply a visitor to an AST node or document.
 *
 * Walks through the tree (depth-first) starting from `node`, calling a
 * `visitor` function with three arguments:
 *   - `key`: For sequence values and map `Pair`, the node's index in the
 *     collection. Within a `Pair`, `'key'` or `'value'`, correspondingly.
 *     `null` for the root node.
 *   - `node`: The current node.
 *   - `path`: The ancestry of the current node.
 *
 * The return value of the visitor may be used to control the traversal:
 *   - `undefined` (default): Do nothing and continue
 *   - `visit.SKIP`: Do not visit the children of this node, continue with next
 *     sibling
 *   - `visit.BREAK`: Terminate traversal completely
 *   - `visit.REMOVE`: Remove the current node, then continue with the next one
 *   - `Node`: Replace the current node, then continue by visiting it
 *   - `number`: While iterating the items of a sequence or map, set the index
 *     of the next step. This is useful especially if the index of the current
 *     node has changed.
 *
 * If `visitor` is a single function, it will be called with all values
 * encountered in the tree, including e.g. `null` values. Alternatively,
 * separate visitor functions may be defined for each `Map`, `Pair`, `Seq`,
 * `Alias` and `Scalar` node. To define the same visitor function for more than
 * one node type, use the `Collection` (map and seq), `Value` (map, seq & scalar)
 * and `Node` (alias, map, seq & scalar) targets. Of all these, only the most
 * specific defined one will be used for each node.
 */
function visit(node, visitor) {
    const visitor_ = initVisitor(visitor);
    if (identity.isDocument(node)) {
        const cd = visit_(null, node.contents, visitor_, Object.freeze([node]));
        if (cd === REMOVE)
            node.contents = null;
    }
    else
        visit_(null, node, visitor_, Object.freeze([]));
}
// Without the `as symbol` casts, TS declares these in the `visit`
// namespace using `var`, but then complains about that because
// `unique symbol` must be `const`.
/** Terminate visit traversal completely */
visit.BREAK = BREAK;
/** Do not visit the children of the current node */
visit.SKIP = SKIP;
/** Remove the current node */
visit.REMOVE = REMOVE;
function visit_(key, node, visitor, path) {
    const ctrl = callVisitor(key, node, visitor, path);
    if (identity.isNode(ctrl) || identity.isPair(ctrl)) {
        replaceNode(key, path, ctrl);
        return visit_(key, ctrl, visitor, path);
    }
    if (typeof ctrl !== 'symbol') {
        if (identity.isCollection(node)) {
            path = Object.freeze(path.concat(node));
            for (let i = 0; i < node.items.length; ++i) {
                const ci = visit_(i, node.items[i], visitor, path);
                if (typeof ci === 'number')
                    i = ci - 1;
                else if (ci === BREAK)
                    return BREAK;
                else if (ci === REMOVE) {
                    node.items.splice(i, 1);
                    i -= 1;
                }
            }
        }
        else if (identity.isPair(node)) {
            path = Object.freeze(path.concat(node));
            const ck = visit_('key', node.key, visitor, path);
            if (ck === BREAK)
                return BREAK;
            else if (ck === REMOVE)
                node.key = null;
            const cv = visit_('value', node.value, visitor, path);
            if (cv === BREAK)
                return BREAK;
            else if (cv === REMOVE)
                node.value = null;
        }
    }
    return ctrl;
}
/**
 * Apply an async visitor to an AST node or document.
 *
 * Walks through the tree (depth-first) starting from `node`, calling a
 * `visitor` function with three arguments:
 *   - `key`: For sequence values and map `Pair`, the node's index in the
 *     collection. Within a `Pair`, `'key'` or `'value'`, correspondingly.
 *     `null` for the root node.
 *   - `node`: The current node.
 *   - `path`: The ancestry of the current node.
 *
 * The return value of the visitor may be used to control the traversal:
 *   - `Promise`: Must resolve to one of the following values
 *   - `undefined` (default): Do nothing and continue
 *   - `visit.SKIP`: Do not visit the children of this node, continue with next
 *     sibling
 *   - `visit.BREAK`: Terminate traversal completely
 *   - `visit.REMOVE`: Remove the current node, then continue with the next one
 *   - `Node`: Replace the current node, then continue by visiting it
 *   - `number`: While iterating the items of a sequence or map, set the index
 *     of the next step. This is useful especially if the index of the current
 *     node has changed.
 *
 * If `visitor` is a single function, it will be called with all values
 * encountered in the tree, including e.g. `null` values. Alternatively,
 * separate visitor functions may be defined for each `Map`, `Pair`, `Seq`,
 * `Alias` and `Scalar` node. To define the same visitor function for more than
 * one node type, use the `Collection` (map and seq), `Value` (map, seq & scalar)
 * and `Node` (alias, map, seq & scalar) targets. Of all these, only the most
 * specific defined one will be used for each node.
 */
async function visitAsync(node, visitor) {
    const visitor_ = initVisitor(visitor);
    if (identity.isDocument(node)) {
        const cd = await visitAsync_(null, node.contents, visitor_, Object.freeze([node]));
        if (cd === REMOVE)
            node.contents = null;
    }
    else
        await visitAsync_(null, node, visitor_, Object.freeze([]));
}
// Without the `as symbol` casts, TS declares these in the `visit`
// namespace using `var`, but then complains about that because
// `unique symbol` must be `const`.
/** Terminate visit traversal completely */
visitAsync.BREAK = BREAK;
/** Do not visit the children of the current node */
visitAsync.SKIP = SKIP;
/** Remove the current node */
visitAsync.REMOVE = REMOVE;
async function visitAsync_(key, node, visitor, path) {
    const ctrl = await callVisitor(key, node, visitor, path);
    if (identity.isNode(ctrl) || identity.isPair(ctrl)) {
        replaceNode(key, path, ctrl);
        return visitAsync_(key, ctrl, visitor, path);
    }
    if (typeof ctrl !== 'symbol') {
        if (identity.isCollection(node)) {
            path = Object.freeze(path.concat(node));
            for (let i = 0; i < node.items.length; ++i) {
                const ci = await visitAsync_(i, node.items[i], visitor, path);
                if (typeof ci === 'number')
                    i = ci - 1;
                else if (ci === BREAK)
                    return BREAK;
                else if (ci === REMOVE) {
                    node.items.splice(i, 1);
                    i -= 1;
                }
            }
        }
        else if (identity.isPair(node)) {
            path = Object.freeze(path.concat(node));
            const ck = await visitAsync_('key', node.key, visitor, path);
            if (ck === BREAK)
                return BREAK;
            else if (ck === REMOVE)
                node.key = null;
            const cv = await visitAsync_('value', node.value, visitor, path);
            if (cv === BREAK)
                return BREAK;
            else if (cv === REMOVE)
                node.value = null;
        }
    }
    return ctrl;
}
function initVisitor(visitor) {
    if (typeof visitor === 'object' &&
        (visitor.Collection || visitor.Node || visitor.Value)) {
        return Object.assign({
            Alias: visitor.Node,
            Map: visitor.Node,
            Scalar: visitor.Node,
            Seq: visitor.Node
        }, visitor.Value && {
            Map: visitor.Value,
            Scalar: visitor.Value,
            Seq: visitor.Value
        }, visitor.Collection && {
            Map: visitor.Collection,
            Seq: visitor.Collection
        }, visitor);
    }
    return visitor;
}
function callVisitor(key, node, visitor, path) {
    if (typeof visitor === 'function')
        return visitor(key, node, path);
    if (identity.isMap(node))
        return visitor.Map?.(key, node, path);
    if (identity.isSeq(node))
        return visitor.Seq?.(key, node, path);
    if (identity.isPair(node))
        return visitor.Pair?.(key, node, path);
    if (identity.isScalar(node))
        return visitor.Scalar?.(key, node, path);
    if (identity.isAlias(node))
        return visitor.Alias?.(key, node, path);
    return undefined;
}
function replaceNode(key, path, node) {
    const parent = path[path.length - 1];
    if (identity.isCollection(parent)) {
        parent.items[key] = node;
    }
    else if (identity.isPair(parent)) {
        if (key === 'key')
            parent.key = node;
        else
            parent.value = node;
    }
    else if (identity.isDocument(parent)) {
        parent.contents = node;
    }
    else {
        const pt = identity.isAlias(parent) ? 'alias' : 'scalar';
        throw new Error(`Cannot replace node with ${pt} parent`);
    }
}

exports.visit = visit;
exports.visitAsync = visitAsync;


/***/ })

/******/ });
/************************************************************************/
/******/ // The module cache
/******/ var __webpack_module_cache__ = {};
/******/ 
/******/ // The require function
/******/ function __nccwpck_require__(moduleId) {
/******/ 	// Check if module is in cache
/******/ 	var cachedModule = __webpack_module_cache__[moduleId];
/******/ 	if (cachedModule !== undefined) {
/******/ 		return cachedModule.exports;
/******/ 	}
/******/ 	// Create a new module (and put it into the cache)
/******/ 	var module = __webpack_module_cache__[moduleId] = {
/******/ 		// no module.id needed
/******/ 		// no module.loaded needed
/******/ 		exports: {}
/******/ 	};
/******/ 
/******/ 	// Execute the module function
/******/ 	var threw = true;
/******/ 	try {
/******/ 		__webpack_modules__[moduleId](module, module.exports, __nccwpck_require__);
/******/ 		threw = false;
/******/ 	} finally {
/******/ 		if(threw) delete __webpack_module_cache__[moduleId];
/******/ 	}
/******/ 
/******/ 	// Return the exports of the module
/******/ 	return module.exports;
/******/ }
/******/ 
/************************************************************************/
/******/ /* webpack/runtime/compat */
/******/ 
/******/ if (typeof __nccwpck_require__ !== 'undefined') __nccwpck_require__.ab = new URL('.', import.meta.url).pathname.slice(import.meta.url.match(/^file:\/\/\/\w:/) ? 1 : 0, -1) + "/";
/******/ 
/************************************************************************/
var __webpack_exports__ = {};

;// CONCATENATED MODULE: external "node:fs"
const external_node_fs_namespaceObject = __WEBPACK_EXTERNAL_createRequire(import.meta.url)("node:fs");
;// CONCATENATED MODULE: external "node:path"
const external_node_path_namespaceObject = __WEBPACK_EXTERNAL_createRequire(import.meta.url)("node:path");
;// CONCATENATED MODULE: external "node:util"
const external_node_util_namespaceObject = __WEBPACK_EXTERNAL_createRequire(import.meta.url)("node:util");
;// CONCATENATED MODULE: ./packages/release-conformance/src/canonical.ts
/** Repository and path of the shared npm release workflow that callers must use. */
const CALLEE_REPOSITORY = '0xPolygon/pipelines';
const CALLEE_PATH = '.github/workflows/apps-npm-release.yml';
/** The archived predecessor of the shared workflow repository; calls to it are still shared-caller calls. */
const ARCHIVED_CALLEE_REPOSITORY = '0xPolygon/apps-team-workflows';
/** True when two `<owner>/<repo>` names are the same repository: GitHub ignores case in both. */
const sameRepository = ({ a, b }) => a.toLowerCase() === b.toLowerCase();
/** `<owner>/<repo>/<path>` with the owner and repository lower-cased and the file path left alone. */
const normalizeWorkflowTarget = (target) => {
    const [owner = '', repo = '', ...rest] = target.split('/');
    return [owner.toLowerCase(), repo.toLowerCase(), ...rest].join('/');
};
/**
 * `with` keys a caller may pass even though the canonical trigger does not. Each is an
 * opt-in input of the shared release workflow that stays off unless the caller sets it:
 * `version_script` lets a repository run its own `ci:version` script. A key here is only
 * allowed while the release workflow still declares it as a `workflow_call` input.
 */
const ALLOWED_OPT_IN_WITH_KEYS = ['version_script'];
/** Fixed settings: the most a caller may grant, and the refs it may use. */
const FIXED_CEILING = {
    contents: 'write',
    'pull-requests': 'write',
    'id-token': 'write',
    attestations: 'write',
    actions: 'read'
};
const FIXED_ALLOWED_REFS = ['main'];
/**
 * The oldest commit of the shared workflow repository a caller may pin to: the
 * one that carries the hardened release path. A pinned commit must descend from
 * it (or be it). Raise this constant in the same pull request whenever a
 * required release control lands, so a pin that predates the control fails the
 * check instead of silently running without it.
 */
const RELEASE_PIN_FLOOR_SHA = '657b133eca35de04127d006dfe2dfd36264c5e2f';
/** A full commit SHA, the only pin form accepted besides the allowed branch refs. */
const FULL_SHA = /^[0-9a-f]{40}$/;
const RANK = { none: 0, read: 1, write: 2 };
const higherLevel = ({ a, b }) => (RANK[a] >= RANK[b] ? a : b);
const levelRank = (level) => RANK[level];
/**
 * The permissions a caller must grant: for each scope, the highest level any
 * job of the release workflow declares. GitHub refuses to start a run whose
 * caller grants less than a called job asks for, so the floor follows the
 * release workflow rather than a copy of it.
 */
const deriveFloor = (release) => {
    const floor = {};
    for (const job of release.jobs) {
        for (const [scope, level] of Object.entries(job.effectivePermissions.scopes)) {
            floor[scope] = higherLevel({ a: floor[scope] ?? 'none', b: level });
        }
    }
    for (const [scope, level] of Object.entries(floor)) {
        if (level === 'none')
            delete floor[scope];
    }
    return floor;
};
/**
 * Builds the caller profile from the canonical trigger and release files:
 * events and inputs the trigger offers, the secret names and `with` keys on
 * its calling job, and the floor from the release file.
 */
const deriveProfile = ({ trigger, release }) => {
    const allowedEvents = {};
    for (const event of trigger.events)
        allowedEvents[event.name] = { inputs: [...event.inputs] };
    const caller = trigger.jobs.find((job) => job.uses !== undefined);
    const declaredInputs = release.events.find((event) => event.name === 'workflow_call')?.inputs ?? [];
    return {
        allowedEvents,
        secretNames: caller ? [...caller.secrets.names] : [],
        withKeys: caller ? [...caller.withKeys] : [],
        optInWithKeys: ALLOWED_OPT_IN_WITH_KEYS.filter((key) => declaredInputs.includes(key)),
        floor: deriveFloor(release),
        ceiling: { ...FIXED_CEILING },
        allowedRefs: [...FIXED_ALLOWED_REFS],
        callee: `${CALLEE_REPOSITORY}/${CALLEE_PATH}`
    };
};

// EXTERNAL MODULE: ./node_modules/.pnpm/yaml@2.8.2/node_modules/yaml/dist/index.js
var dist = __nccwpck_require__(6159);
;// CONCATENATED MODULE: ./packages/release-conformance/src/exceptions.ts

/** The comment keyword that introduces an exception. One constant so a rename is a one-line change. */
const EXCEPTION_MARKER = 'release-conformance-exception';
/** An exception may reach at most this many days past today (UTC), about one year. */
const MAX_EXCEPTION_DAYS = 366;
const WAIVABLE_RULE_IDS = [
    'caller/callee',
    'caller/events',
    'caller/permissions-ceiling',
    'caller/permissions-floor',
    'caller/secrets',
    'caller/inputs',
    'publisher/split',
    'publisher/no-cache',
    'publisher/environment',
    'publisher/events',
    // Waivable for now: a publishing workflow_dispatch may still be waived with a dated marker.
    'publisher/publishing-dispatch',
    'publisher/unreadable-local-action',
    'publisher/possible-publish',
    'publisher/npm-token-unconfined',
    'runner/registry-fetch'
];
/**
 * Rules that protect the publishing credential itself: untrusted triggers, inherited secrets, and
 * the publishing token reaching a job that runs repository or dependency code. A marker for one of
 * these is refused, never honoured. Each id names exactly one condition, so waiving a neighbouring
 * rule never unlocks one of these.
 */
const NEVER_WAIVABLE_RULE_IDS = [
    'caller/secrets-inherit',
    'caller/pull-request-target',
    'caller/publish-permission-scope',
    'publisher/pull-request-target',
    'publisher/id-token-with-code',
    'publisher/token-with-code',
    // A registry fetch at run time in a job holding a credential runs code the lockfile never vouched for.
    'runner/registry-fetch-with-credential'
];
const DAY_MS = 86_400_000;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
/** Epoch milliseconds of a real calendar date `YYYY-MM-DD` at UTC midnight, or undefined. */
const parseUtcDate = (value) => {
    if (!DATE_SHAPE.test(value))
        return undefined;
    const time = Date.parse(`${value}T00:00:00Z`);
    if (Number.isNaN(time))
        return undefined;
    return new Date(time).toISOString().startsWith(value) ? time : undefined;
};
const isCommentToken = (value) => 'type' in value &&
    value.type === 'comment' &&
    'offset' in value &&
    typeof value.offset === 'number' &&
    'source' in value &&
    typeof value.source === 'string';
const visit = (value, out) => {
    if (Array.isArray(value)) {
        for (const item of value)
            visit(item, out);
        return;
    }
    if (typeof value !== 'object' || value === null)
        return;
    if (isCommentToken(value))
        out.push({ offset: value.offset, source: value.source });
    for (const child of Object.values(value))
        visit(child, out);
};
/**
 * Real YAML comments only. Reading the token stream (not the raw lines) keeps a `#` line inside a
 * `run:` block or a quoted string from counting as a marker.
 */
const readComments = (text) => {
    const found = [];
    for (const token of new dist/* Parser */.iX().parse(text))
        visit(token, found);
    return found.map(({ offset, source }) => {
        let line = 1;
        for (let i = 0; i < offset; i++)
            if (text.charCodeAt(i) === 10)
                line++;
        return { line, text: source };
    });
};
/** Matched case-insensitively so a marker in the wrong case is reported, not silently ignored. */
const MARKER_COMMENT = new RegExp(`^#\\s*(${EXCEPTION_MARKER}):(.*)$`, 'is');
const parseMarker = ({ body, today }) => {
    const match = /^\s*(\S+)\s+until\s+(\S+)(?:\s+(.*\S))?\s*$/s.exec(body);
    if (!match) {
        return {
            ok: false,
            problem: `expected "${EXCEPTION_MARKER}: <rule id> until <YYYY-MM-DD> <reason>"`
        };
    }
    const [, ruleId = '', until = '', reason = ''] = match;
    if (!WAIVABLE_RULE_IDS.includes(ruleId) && !NEVER_WAIVABLE_RULE_IDS.includes(ruleId)) {
        return { ok: false, problem: `"${ruleId}" is not a rule id` };
    }
    const untilTime = parseUtcDate(until);
    if (untilTime === undefined) {
        return { ok: false, problem: `"${until}" is not a calendar date in YYYY-MM-DD form` };
    }
    if (reason.trim() === '')
        return { ok: false, problem: 'a reason is required after the date' };
    const todayTime = parseUtcDate(today);
    if (todayTime === undefined)
        return { ok: false, problem: 'the current date is not valid' };
    if (untilTime < todayTime)
        return { ok: false, problem: `the exception expired on ${until}` };
    if ((untilTime - todayTime) / DAY_MS > MAX_EXCEPTION_DAYS) {
        return { ok: false, problem: `the date is more than ${MAX_EXCEPTION_DAYS} days ahead` };
    }
    return { ok: true, ruleId, until, reason: reason.trim() };
};
const invalid = ({ file, line, message }) => ({ ruleId: 'exception/invalid', file, line, message, severity: 'error' });
/**
 * Reads exception markers from each file's comments and applies them: a valid marker removes that
 * rule's findings in its own file and is reported as an active exception. A marker that is
 * malformed, expired, too far ahead, for an unknown rule, or for a rule that cannot be waived is an
 * `exception/invalid` finding and waives nothing. A valid marker with nothing to waive is a notice.
 * `today` is a UTC `YYYY-MM-DD` date supplied by the caller.
 */
const applyExceptions = ({ findings, files, today }) => {
    const added = [];
    const exceptions = [];
    const waived = new Set();
    for (const { model } of files) {
        for (const comment of readComments(model.text)) {
            const match = MARKER_COMMENT.exec(comment.text);
            if (!match)
                continue;
            const { line } = comment;
            if (match[1] !== EXCEPTION_MARKER) {
                added.push(invalid({
                    file: model.file,
                    line,
                    message: `Exception marker ignored: the keyword must be written in lower case as "${EXCEPTION_MARKER}".`
                }));
                continue;
            }
            const parsed = parseMarker({ body: match[2] ?? '', today });
            if (!parsed.ok) {
                added.push(invalid({
                    file: model.file,
                    line,
                    message: `Exception marker ignored: ${parsed.problem}.`
                }));
                continue;
            }
            if (NEVER_WAIVABLE_RULE_IDS.includes(parsed.ruleId)) {
                added.push(invalid({
                    file: model.file,
                    line,
                    message: `Exception marker refused: ${parsed.ruleId} cannot be waived.`
                }));
                continue;
            }
            const matched = findings.filter((f) => f.file === model.file && f.ruleId === parsed.ruleId);
            if (matched.length === 0) {
                added.push({
                    ruleId: 'exception/unused',
                    file: model.file,
                    line,
                    message: `Exception marker for ${parsed.ruleId} has no matching finding and can be removed.`,
                    severity: 'notice'
                });
                continue;
            }
            for (const finding of matched)
                waived.add(finding);
            exceptions.push({
                ruleId: parsed.ruleId,
                file: model.file,
                until: parsed.until,
                reason: parsed.reason,
                line
            });
        }
    }
    return { findings: [...findings.filter((f) => !waived.has(f)), ...added], exceptions };
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/safe-read.ts


/**
 * The first directory on the way to `relative` (a path under `root`) that is a link, or
 * undefined. `O_NOFOLLOW` covers only the last path component, so a linked parent such as
 * `.github` or `.github/actions` is checked here, one component at a time, before anything is read.
 */
const linkedParent = ({ root, relative }) => {
    const parts = relative.split('/').filter((part) => part !== '' && part !== '.');
    let walked = '';
    for (const part of parts) {
        walked = walked === '' ? part : `${walked}/${part}`;
        try {
            if ((0,external_node_fs_namespaceObject.lstatSync)((0,external_node_path_namespaceObject.join)(root, walked)).isSymbolicLink())
                return walked;
        }
        catch {
            return undefined;
        }
    }
    return undefined;
};
/**
 * Reads a file through one descriptor: the type and size checks are made on the
 * descriptor that is then read, so the path cannot be swapped between the check
 * and the read. `O_NOFOLLOW` refuses a link as the final path component and
 * `O_NONBLOCK` keeps the open of a pipe from waiting for a writer.
 */
const readRegularFile = ({ path, maxBytes }) => {
    let fd;
    try {
        fd = (0,external_node_fs_namespaceObject.openSync)(path, external_node_fs_namespaceObject.constants.O_RDONLY | (external_node_fs_namespaceObject.constants.O_NOFOLLOW ?? 0) | (external_node_fs_namespaceObject.constants.O_NONBLOCK ?? 0));
    }
    catch (err) {
        const code = err instanceof Error && 'code' in err ? err.code : undefined;
        if (code === 'ENOENT' || code === 'ENOTDIR')
            return { kind: 'missing' };
        if (code === 'ELOOP')
            return { kind: 'not-regular' };
        throw err;
    }
    try {
        const info = (0,external_node_fs_namespaceObject.fstatSync)(fd);
        if (info.isDirectory())
            return { kind: 'directory' };
        if (!info.isFile())
            return { kind: 'not-regular' };
        if (info.size > maxBytes)
            return { kind: 'too-large' };
        return { kind: 'text', text: (0,external_node_fs_namespaceObject.readFileSync)(fd, 'utf8') };
    }
    finally {
        (0,external_node_fs_namespaceObject.closeSync)(fd);
    }
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/shell-commands.ts
/**
 * Reads shell text the way the release rules need it: which commands publish a
 * package, which install or run repository code, and which package scripts a
 * command refers to. Nothing here runs a command; it only reads text.
 */

/** Length of a backslash-newline at `at` (2, or 3 for CRLF), else 0: the only place bash joins two lines. */
const continuationLength = (text, at) => {
    if (text[at + 1] === '\n')
        return 2;
    return text[at + 1] === '\r' && text[at + 2] === '\n' ? 3 : 0;
};
/**
 * Drops shell comments so a comment that names a publish command does not count
 * as running it. A `#` only starts a comment outside single and double quotes
 * and at the start of a word, so `echo "Release #12" && npm publish` keeps its
 * publish command. An unbalanced quote leaves later comments in place, which
 * errs towards seeing more commands, never fewer.
 */
const stripShellComments = (text) => {
    let out = '';
    let quote;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index] ?? '';
        if (quote !== undefined) {
            if (char === '\\' && quote === '"') {
                const join = continuationLength(text, index);
                if (join > 0) {
                    out += ' ';
                    index += join - 1;
                    continue;
                }
                out += char + (text[index + 1] ?? '');
                index += 1;
                continue;
            }
            if (char === quote)
                quote = undefined;
            out += char;
            continue;
        }
        if (char === '\\') {
            const join = continuationLength(text, index);
            if (join > 0) {
                out += ' ';
                index += join - 1;
                continue;
            }
            out += char + (text[index + 1] ?? '');
            index += 1;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            out += char;
            continue;
        }
        const previous = text[index - 1];
        if (char === '#' && (previous === undefined || /\s/.test(previous))) {
            while (index + 1 < text.length && text[index + 1] !== '\n')
                index += 1;
            continue;
        }
        out += char;
    }
    return out;
};
/**
 * The one form every matcher reads: comments removed and backslash line continuations joined, in one
 * pass. A continuation joins only where bash joins: a comment ends at its newline whatever precedes it,
 * and `\\` before a newline is a literal backslash and a line break, so the next line stays its own.
 */
const normalizeShell = (text) => stripShellComments(text);
/** Text that names the setting which adds the workspace root to `-r`: a flag, an `.npmrc` key, an environment variable. */
const INCLUDE_ROOT_SETTING = /include[-_]?workspace[-_]?root/i;
/**
 * True for the word `publish`, alone or with shell syntax glued to it (`publish>out.log`, `publish<<<y`,
 * `publish\n` inside printed text). A name that merely starts with it (`publishConfig`, `publish-please`,
 * `publish:docs`) is not. A single anchored test, so the cost is linear in the word.
 */
const isPublishWord = (word) => /^publish(?:[^A-Za-z0-9_:-]|$)/.test(word);
/**
 * npm resolves any unambiguous prefix of a command name, and `pu`, `pub`, `publ`, `publi` and `publis`
 * all resolve to `publish` (checked with the npm command table: `p` alone is ambiguous). Other managers
 * are not given prefixes here: none is known to accept them.
 */
const isNpmPublishWord = (word) => /^pu(?:b(?:l(?:i(?:s(?:h)?)?)?)?)?(?:[^A-Za-z0-9_:-]|$)/.test(word);
/** The publish-word test for one tool: npm also accepts its abbreviations. */
const publishWordTest = (tool) => tool === 'npm' ? isNpmPublishWord : isPublishWord;
/**
 * Drops an `@<version or tag>` suffix from a tool word (`npm@11` is `npm`, `@changesets/cli@3` is
 * `@changesets/cli`), so a pinned or tagged tool is read as the tool. The scope's own leading `@` stays.
 */
const stripVersion = (word) => {
    const at = word.indexOf('@', 1);
    return at > 0 ? word.slice(0, at) : word;
};
const noFacts = () => ({
    publishes: false,
    livePublishes: false,
    fileWrites: [],
    runsCode: false,
    runsOther: false,
    runsOtherCode: false,
    scripts: [],
    registryRunners: [],
    runnerSites: [],
    npmUpgrades: []
});
const merge = (into, from) => {
    if (from.publishes)
        into.publishes = true;
    if (from.livePublishes)
        into.livePublishes = true;
    into.fileWrites.push(...from.fileWrites);
    if (from.runsCode)
        into.runsCode = true;
    if (from.runsOther)
        into.runsOther = true;
    if (from.runsOtherCode)
        into.runsOtherCode = true;
    if (from.tooDeep)
        into.tooDeep = true;
    if (from.npmSelfUpgrade)
        into.npmSelfUpgrade = true;
    into.npmUpgrades.push(...from.npmUpgrades);
    into.scripts.push(...from.scripts);
    into.registryRunners.push(...from.registryRunners);
    into.runnerSites.push(...from.runnerSites);
};
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'lerna']);
/**
 * npm's documented command aliases, taken from the `aliases:` line of each page under
 * `docs/content/commands/` (npm 11.20): npm-init, npm-install, npm-ci, npm-install-ci-test,
 * npm-install-test, npm-run, npm-test and npm-exec. Each alias reads exactly as its command does, so the
 * parser and the text test both go through `canonicalNpmSub` and cannot drift apart. `create`, the other
 * alias of `init`, is left out on purpose: it is a runner even without an argument, `init` is not.
 */
const NPM_ALIASES = {
    init: ['innit'],
    install: [
        'add',
        'i',
        'in',
        'ins',
        'inst',
        'insta',
        'instal',
        'isnt',
        'isnta',
        'isntal',
        'isntall'
    ],
    ci: ['clean-install', 'ic', 'install-clean', 'isntall-clean'],
    'install-test': ['it', 'install-ci-test', 'cit', 'clean-install-test', 'sit'],
    run: ['run-script', 'rum', 'urn'],
    test: ['tst', 't'],
    exec: ['x']
};
const NPM_CANONICAL = new Map(Object.entries(NPM_ALIASES).flatMap(([command, aliases]) => aliases.map((alias) => [alias, command])));
/** The command an npm subcommand word names, with documented aliases resolved. */
const canonicalNpmSub = (sub) => NPM_CANONICAL.get(sub) ?? sub;
/** Runs a package binary that is not installed yet: the command that follows is the real one. */
const BINARY_RUNNERS = new Set(['npx', 'pnpx', 'bunx']);
const CODE_SUBCOMMANDS = new Set([
    'install',
    'i',
    'ci',
    'add',
    'test',
    't',
    'build',
    'lint',
    'install-test',
    'it',
    'rebuild',
    'rb'
]);
/** Subcommands that put a package on the machine's global path (or change one already there). */
const GLOBAL_CHANGE_SUBCOMMANDS = new Set([
    'install',
    'i',
    'add',
    'ci',
    'install-test',
    'it',
    'update',
    'up',
    'upgrade',
    'link',
    'ln'
]);
/** An npm self-upgrade names npm at one exact version, so what installs is fixed and reviewable. */
const EXACT_NPM_SELF_UPGRADE = /^npm@\d+\.\d+\.\d+$/;
const GLOBAL_FLAG_WORDS = new Set(['-g', '--global', '--location=global']);
/** A redirection word: `>file`, `>>file`, `2>&1`, `&>file`, or a bare operator whose target is the next word. */
const REDIRECTION_WORD = /^(?:[0-9]*|&)>>?(?:&[0-9-]+|\S*)$/;
const REDIRECTION_OPERATOR = /^(?:[0-9]*|&)>>?$/;
/** A forwarded-arguments word (`"$@"`, `$*`) stands for flags and packages the caller chose. */
const FORWARDED_ARGS_WORD = /^["']?\$[@*]["']?$/;
/**
 * `npm install|i <global flag> npm@<x.y.z>` and nothing else: no other flag, word or forwarded arguments,
 * and only shell redirections after it. The package manager's name has already been taken off `rest`.
 */
const isExactNpmSelfUpgrade = (rest) => {
    const kept = [];
    let redirected = false;
    for (let index = 0; index < rest.length; index += 1) {
        const token = rest[index] ?? '';
        if (REDIRECTION_WORD.test(token)) {
            redirected = true;
            if (REDIRECTION_OPERATOR.test(token))
                index += 1;
        }
        else if (redirected)
            return false;
        else
            kept.push(token);
    }
    if (kept.some((token) => FORWARDED_ARGS_WORD.test(token)))
        return false;
    let globalFlags = 0;
    const words = [];
    for (let index = 0; index < kept.length; index += 1) {
        const token = kept[index] ?? '';
        if (!token.startsWith('-'))
            words.push(token);
        else if (GLOBAL_FLAG_WORDS.has(token))
            globalFlags += 1;
        else if (OUTPUT_ONLY_FLAGS.has(token))
            continue;
        else if (token === '--loglevel') {
            // The value is the next word; any level outside the list (or none) leaves the flag unread.
            if (!LOG_LEVELS.has(kept[index + 1] ?? ''))
                return false;
            index += 1;
        }
        else if (!(token.startsWith('--loglevel=') && LOG_LEVELS.has(token.slice(11))))
            return false;
    }
    return (globalFlags === 1 &&
        words.length === 2 &&
        (words[0] === 'install' || words[0] === 'i') &&
        EXACT_NPM_SELF_UPGRADE.test(words[1] ?? ''));
};
/** Flags that change only what npm prints or checks on the side, never what it installs or from where. */
const OUTPUT_ONLY_FLAGS = new Set([
    '--no-fund',
    '--no-audit',
    '--silent',
    '-s',
    '--quiet',
    '-q',
    '--no-progress',
    '--no-update-notifier'
]);
const LOG_LEVELS = new Set([
    'silent',
    'error',
    'warn',
    'notice',
    'http',
    'info',
    'verbose',
    'silly'
]);
/** `corepack` subcommands that download a package manager, so they run code the repository did not vouch for. */
const COREPACK_FETCH_SUBCOMMANDS = new Set(['prepare', 'install', 'use', 'up']);
/** A command that carried the allowance but runs more than it names: the install now counts as code. */
const withoutAllowedGlobal = (facts) => facts.allowedGlobal === true
    ? { ...facts, allowedGlobal: false, npmSelfUpgrade: false, runsCode: true }
    : { ...facts, allowedGlobal: false, npmSelfUpgrade: false };
/** Commands that add arguments to, or choose, the command they run, so what runs is no longer what is written. */
const ARGUMENT_ADDING_WRAPPERS = new Set(['xargs', 'parallel', 'find', 'fd', 'entr', 'rargs']);
const CODE_SCRIPTS = /^(?:build|test|lint|prepublishOnly|prepublish|prepare|prepack)(?::.*)?$/;
const RUN_SUBCOMMANDS = new Set(['run', 'run-script']);
const EXEC_SUBCOMMANDS = new Set(['exec', 'dlx', 'x']);
/**
 * The runner name when `<manager> <sub>` fetches from the registry at run time, else undefined.
 * npm resolves any unambiguous prefix of a command name and `exe` is the only abbreviation of `exec`
 * (`ex` also starts `explain` and `explore`); `x` is npm's and bun's alias. `pnpm exec` and `yarn exec`
 * run what the lockfile installed, so they are not registry runners.
 */
const registryRunner = ({ manager, sub, arg }) => {
    if (manager === 'npm' && (sub === 'exec' || sub === 'exe' || sub === 'x'))
        return `npm ${sub}`;
    if (manager === 'bun' && sub === 'x')
        return 'bun x';
    if ((manager === 'pnpm' || manager === 'yarn') && sub === 'dlx')
        return `${manager} dlx`;
    // `<manager> create <x>` runs the `create-<x>` package; `npm init <x>` is the same thing. A bare
    // `npm init` only writes a package.json, so it needs a package argument. pnpm, yarn and bun init do not fetch.
    if (sub === 'create' && PACKAGE_MANAGER_CREATORS.has(manager))
        return `${manager} create`;
    if (manager === 'npm' && canonicalNpmSub(sub) === 'init' && arg !== undefined)
        return 'npm init';
    return undefined;
};
const PACKAGE_MANAGER_CREATORS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** Subcommands that wrap another command whose own words follow (`npm stage publish`, `yarn npm publish`). */
const WRAPPING_SUBCOMMANDS = new Set([
    'stage',
    'npm',
    'workspaces',
    'workspace',
    'foreach',
    'recursive',
    'multi'
]);
/** Package-manager commands that are not a package script, so `pnpm <word>` for these is not a script. */
const BUILTIN_COMMANDS = new Set([
    'access',
    'approve-builds',
    'audit',
    'bin',
    'cache',
    'config',
    'create',
    'deploy',
    'deprecate',
    'dist-tag',
    'env',
    'fetch',
    'help',
    'import',
    'info',
    'init',
    'licenses',
    'link',
    'list',
    'login',
    'logout',
    'ls',
    'node',
    'outdated',
    'owner',
    'pack',
    'patch',
    'patch-commit',
    'prune',
    'publish',
    'remove',
    'rm',
    'root',
    'set',
    'setup',
    'store',
    'team',
    'token',
    'unlink',
    'unpublish',
    'up',
    'update',
    'upgrade',
    'version',
    'view',
    'whoami',
    'why'
]);
const SHELL_KEYWORDS = new Set([
    'if',
    'then',
    'else',
    'elif',
    'do',
    'while',
    'until',
    '!',
    '{',
    '(',
    'corepack'
]);
/**
 * Commands that run the command that follows them. Their own flags (and the values some flags
 * take) are skipped to reach it, so `timeout 300 npm publish` and `xargs -n1 npm publish` read as
 * the publish they run.
 */
const WRAPPER_VALUE_FLAGS = new Map([
    [
        'xargs',
        new Set([
            '-a',
            '-d',
            '-E',
            '-e',
            '-I',
            '-i',
            '-L',
            '-l',
            '-n',
            '-P',
            '-s',
            '--arg-file',
            '--delimiter',
            '--max-args',
            '--max-procs',
            '--max-lines',
            '--max-chars'
        ])
    ],
    ['timeout', new Set(['-s', '--signal', '-k', '--kill-after'])],
    [
        'sudo',
        new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '-R', '--user', '--group'])
    ],
    ['doas', new Set(['-u', '-C'])],
    ['env', new Set(['-u', '-C', '--unset', '--chdir'])],
    ['nice', new Set(['-n', '--adjustment'])],
    ['ionice', new Set(['-c', '-n', '-p', '-P', '-u'])],
    ['exec', new Set(['-a'])],
    ['nohup', new Set()],
    ['time', new Set(['-f', '-o', '--format', '--output'])],
    ['command', new Set()],
    ['setsid', new Set()],
    ['stdbuf', new Set(['-i', '-o', '-e'])],
    ['cross-env', new Set()],
    ['cross-env-shell', new Set()],
    ['retry', new Set(['-t', '-d', '--times', '--delay', '--max-tries'])],
    ['watch', new Set(['-n', '--interval', '-d'])],
    ['parallel', new Set(['-j', '-n', '-N', '-S', '-a', '--jobs', '--sshlogin'])]
]);
/** Tools that run the command after `--` once they have loaded secrets or an env file. */
const DASH_DASH_WRAPPERS = new Set([
    'doppler',
    'op',
    'dotenv',
    'dotenvx',
    'dotenv-cli',
    'infisical'
]);
const DASH_DASH_VALUE_FLAGS = new Set([
    '-e',
    '-f',
    '-c',
    '-p',
    '-v',
    '-o',
    '--env-file',
    '--project',
    '--config',
    '--env',
    '--environment'
]);
const DOCKER_VALUE_FLAGS = new Set([
    '-e',
    '-v',
    '-w',
    '-u',
    '-p',
    '-l',
    '-h',
    '-m',
    '--env',
    '--env-file',
    '--volume',
    '--workdir',
    '--user',
    '--name',
    '--entrypoint',
    '--network',
    '--platform',
    '--publish',
    '--label',
    '--hostname',
    '--mount',
    '--memory',
    '--cpus'
]);
/** Commands that take their command as a quoted string argument (or run a shell on one), so each quoted string is read as shell text. */
const STRING_RUNNERS = new Set([
    'trap',
    'bash',
    'sh',
    'zsh',
    'dash',
    'ksh',
    'su',
    'script',
    'watch',
    'eval',
    'concurrently',
    'start-server-and-test',
    'parallel',
    'docker',
    'podman',
    'nix',
    'nix-shell',
    'ssh',
    'flock',
    'xargs',
    'retry',
    'cross-env-shell',
    'npm-run-all',
    'run-p',
    'run-s'
]);
const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const DURATION = /^\d+(?:\.\d+)?[smhd]?$/;
/** Nesting deeper than this is not a real command line; the parser stops following it and fails closed. */
const MAX_DEPTH = 8;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const DIR_FLAGS = new Set(['--dir', '-C', '--prefix', '--cwd']);
const WIDE_FLAGS = new Set(['-r', '--recursive', '--workspaces', '-ws', '--filter', '-F']);
/** Value flags of the publish commands, so `npm --tag beta publish` still reads `publish` as the subcommand. */
const PUBLISH_VALUE_FLAGS = new Set([
    '--tag',
    '--registry',
    '--otp',
    '--access',
    '--userconfig',
    '--globalconfig',
    '--cache',
    '--loglevel',
    '--publish-branch',
    '--scope',
    '--dist-tag',
    '--npm-tag',
    '--git-remote',
    '--reporter',
    '--config'
]);
/** Flags that take a separate value, so the value is not the subcommand. */
const flagTakesValue = ({ manager, flag }) => {
    if (DIR_FLAGS.has(flag) || flag === '--filter' || flag === '-F' || flag === '--filter-prod')
        return true;
    if (flag === '--workspace')
        return true;
    if (PUBLISH_VALUE_FLAGS.has(flag))
        return true;
    if (flag === '-w' || flag === '-m')
        return manager === (flag === '-w' ? 'npm' : 'lerna');
    return flag === '--package' || flag === '-p';
};
const QUOTES = new Set(['"', "'", '`']);
/** Strips quote characters from both ends of a word, by index so the cost is linear in its length. */
const unquote = (token) => {
    let start = 0;
    let end = token.length;
    while (start < end && QUOTES.has(token[start] ?? ''))
        start += 1;
    while (end > start && QUOTES.has(token[end - 1] ?? ''))
        end -= 1;
    return token.slice(start, end);
};
/** Index of the word after a `NAME=value` word, past the rest of a quoted value that holds spaces. */
const skipAssignment = ({ words, index }) => {
    const token = words[index] ?? '';
    const value = token.slice(token.indexOf('=') + 1);
    const open = value[0];
    let next = index + 1;
    if ((open === '"' || open === "'") && !(value.length > 1 && value.endsWith(open))) {
        while (next < words.length && !(words[next] ?? '').endsWith(open))
            next += 1;
        next += 1;
    }
    return next;
};
/**
 * Unquotes words one by one, but reads a quoted `NAME="a b"` value from the raw words first: once the
 * quotes are stripped the end of the value can no longer be found, and `PATH="$PATH"` would swallow
 * the rest of the line. Each assignment becomes a single word without quotes.
 */
const unquoteWords = (raw) => {
    const out = [];
    let index = 0;
    while (index < raw.length) {
        const token = raw[index] ?? '';
        if (!ASSIGNMENT.test(token)) {
            out.push(unquote(token));
            index += 1;
            continue;
        }
        const next = skipAssignment({ words: raw, index });
        out.push(raw
            .slice(index, next)
            .map((word, at) => at === 0
            ? word.slice(0, word.indexOf('=') + 1) + unquote(word.slice(word.indexOf('=') + 1))
            : unquote(word))
            .join(' '));
        index = next;
    }
    return out;
};
/** An environment assignment that turns lifecycle scripts off for the package manager it prefixes. */
const IGNORE_SCRIPTS_ENV = /^npm_config_ignore_scripts=["']?(?:true|1)["']?$/i;
/** The word after a bare `--ignore-scripts` that switches it off: false, 0, no, quoted or not, or not a plain word. */
const IGNORE_SCRIPTS_OFF_VALUE = /^["']?(?:false|0|no)["']?$/i;
/** A value built by the shell (`$X`, a substitution) is not known to be `true`. */
const isShellBuilt = (word) => /[$`(]/.test(word);
const IGNORE_SCRIPTS_FLAG = /^--ignore-scripts(?:=(?:true|1))?$/;
/**
 * pnpm reads `.pnpmfile.cjs` at install time and runs it, even with `--ignore-scripts`; only
 * `--ignore-pnpmfile` stops that, so an install is confined for pnpm only when it carries both.
 */
const IGNORE_PNPMFILE_FLAG = /^--ignore-pnpmfile(?:=(?:true|1))?$/;
const IGNORE_PNPMFILE_OVERRIDE_FLAG = /^(?:--no-ignore-pnpmfile|--ignore-pnpmfile=(?!(?:true|1)$).*|--config\.ignore-pnpmfile.*|--global-pnpmfile.*)$/;
/** Any later word that can switch the setting back on, so an install that also says so is read. */
const IGNORE_SCRIPTS_OVERRIDE_ENV = /^npm_config_ignore_scripts=/i;
const IGNORE_SCRIPTS_OVERRIDE_FLAG = /^(?:--no-ignore-scripts|--ignore-scripts=(?!(?:true|1)$).*|--config\.ignore-scripts.*)$/;
/**
 * Words with `--ignore-scripts` placed after a package manager's name, for a command that carried
 * `npm_config_ignore_scripts=true` in its environment: the install then reads no lifecycle script.
 */
const withIgnoreScripts = ({ words, overridden }) => {
    const [first, ...rest] = words;
    return first !== undefined && PACKAGE_MANAGERS.has(stripVersion(basename(first)))
        ? [first, '--ignore-scripts', ...(overridden ? ['--no-ignore-scripts'] : []), ...rest]
        : words;
};
/**
 * Splits on whitespace, but keeps a `${{ ... }}` expression inside one word, so
 * `NPM_TOKEN=${{ secrets.NPM_TOKEN }} pnpm build` is an assignment followed by the command, not a command
 * named `secrets.NPM_TOKEN`.
 */
const splitWords = (text) => text.match(/(?:\$\{\{[\s\S]*?\}\}|\S)+/g) ?? [];
/** Words of one command with leading shell keywords, variable assignments and wrappers removed. */
const commandWords = (segment) => {
    const raw = splitWords(segment.trim().replace(/^[({]+\s*/, ''));
    let index = 0;
    let ignoreScripts = false;
    let overridden = false;
    let prefixed = false;
    while (index < raw.length) {
        const token = raw[index] ?? '';
        // `corepack enable` is judged as itself (it only writes shims); other corepack words run the manager that follows.
        if (token === 'corepack' && raw[index + 1] === 'enable')
            break;
        // `corepack prepare`, `install`, `use` and `up` download a manager: judged as themselves, not as the manager that follows.
        if (token === 'corepack' && COREPACK_FETCH_SUBCOMMANDS.has(raw[index + 1] ?? ''))
            break;
        if (SHELL_KEYWORDS.has(token)) {
            // `corepack npm ...` runs the manager corepack pins, which is not the manager as written.
            if (token === 'corepack')
                prefixed = true;
            index += 1;
            continue;
        }
        // `function name { body; }` on one line: the keyword and name are dropped and the body is read as a command.
        if (token === 'function' && index + 1 < raw.length) {
            index += 2;
            continue;
        }
        if (ASSIGNMENT.test(token)) {
            prefixed = true;
            if (IGNORE_SCRIPTS_ENV.test(token))
                ignoreScripts = true;
            else if (IGNORE_SCRIPTS_OVERRIDE_ENV.test(token))
                overridden = true;
            index = skipAssignment({ words: raw, index });
            continue;
        }
        break;
    }
    const words = unquoteWords(raw.slice(index));
    return { words: ignoreScripts ? withIgnoreScripts({ words, overridden }) : words, prefixed };
};
const basename = (word) => word.replace(/^.*\//, '');
const tooDeepFacts = () => ({
    publishes: true,
    livePublishes: true,
    fileWrites: [],
    runsCode: true,
    runsOther: true,
    runsOtherCode: false,
    scripts: [],
    registryRunners: [],
    runnerSites: [],
    npmUpgrades: [],
    tooDeep: true
});
/** The command a wrapper runs: its own flags (and their values), assignments and a leading duration skipped. */
const wrappedCommand = ({ name, rest }) => {
    const valueFlags = WRAPPER_VALUE_FLAGS.get(name) ?? new Set();
    let index = 0;
    let sawDuration = false;
    let ignoreScripts = false;
    let overridden = false;
    while (index < rest.length) {
        const token = rest[index] ?? '';
        if (token === '--') {
            index += 1;
            break;
        }
        if (token.startsWith('-') && token.length > 1) {
            index += valueFlags.has(token) ? 2 : 1;
            continue;
        }
        if ((name === 'env' || name === 'cross-env' || name === 'cross-env-shell') &&
            ASSIGNMENT.test(token)) {
            if (IGNORE_SCRIPTS_ENV.test(token))
                ignoreScripts = true;
            else if (IGNORE_SCRIPTS_OVERRIDE_ENV.test(token))
                overridden = true;
            index = skipAssignment({ words: rest, index });
            continue;
        }
        if ((name === 'timeout' || name === 'retry') && !sawDuration && DURATION.test(token)) {
            sawDuration = true;
            index += 1;
            continue;
        }
        break;
    }
    const words = rest.slice(index);
    return ignoreScripts ? withIgnoreScripts({ words, overridden }) : words;
};
/** `bash -c "<command>"`: the words after the `-c` flag are the command it runs. */
const shellCommandString = (rest) => {
    for (let index = 0; index < rest.length; index += 1) {
        const token = rest[index] ?? '';
        if (!token.startsWith('-') && !token.startsWith('+'))
            return [];
        if (/^[-+][A-Za-z]*c[A-Za-z]*$/.test(token))
            return rest.slice(index + 1);
        // An option cluster ending in `o` (`-euo pipefail`) takes the option name as its value.
        if (/^[-+][A-Za-z]*o$/.test(token))
            index += 1;
    }
    return [];
};
/** The command after the first `--`, or after the tool's own flags when there is none (`doppler run -- cmd`, `dotenv -e .env cmd`). */
const afterDashDash = (rest) => {
    const at = rest.indexOf('--');
    if (at >= 0)
        return rest.slice(at + 1);
    let index = rest[0] === 'run' ? 1 : 0;
    while (index < rest.length && (rest[index] ?? '').startsWith('-'))
        index += DASH_DASH_VALUE_FLAGS.has(rest[index] ?? '') ? 2 : 1;
    return rest.slice(index);
};
/** `su user -c cmd`, `script -qc cmd`, `nix develop -c cmd`: the words after the command flag. */
const afterCommandFlag = (rest) => {
    const at = rest.findIndex((token) => /^-[A-Za-z]*c$/.test(token) || token === '--command');
    return at < 0 ? [] : rest.slice(at + 1);
};
/** `docker run [flags] <image> <command>`: the command after the image (or the container for `exec`). */
const dockerCommand = (rest) => {
    if (rest[0] !== 'run' && rest[0] !== 'exec')
        return [];
    let index = 1;
    while (index < rest.length) {
        const token = rest[index] ?? '';
        if (token === '--') {
            index += 1;
            break;
        }
        if (!token.startsWith('-'))
            break;
        index += DOCKER_VALUE_FLAGS.has(token) ? 2 : 1;
    }
    return rest.slice(index + 1);
};
/** `find ... -exec <command> {} \;` runs the command that follows the `-exec` family flag. */
const findExecCommand = (rest) => {
    const at = rest.findIndex((token) => ['-exec', '-execdir', '-ok', '-okdir'].includes(token));
    return at < 0 ? [] : rest.slice(at + 1);
};
/**
 * Release tools that publish a package when run with no subcommand: `semantic-release`, `release-it`
 * and `np`. Matched as the command word only (after any path and `@version` are dropped), never as an
 * argument or a substring, so `npm`, `np-helper` and `echo np` are not publishes.
 */
const PUBLISH_BINARIES = new Set(['semantic-release', 'release-it', 'np']);
/** Flags that make one of those tools plan or preview without publishing. */
const DRY_RUN_FLAGS = new Set(['--dry-run', '-d', '--preview']);
/**
 * Confinement is an allowlist: in a step that holds the npm token, a command is harmless only when it
 * is a confined install or one of these, and every other word (an unknown tool, a variable, a path, a
 * wrapper around either) may run repository or third-party code. Each entry only prints, tests,
 * sets shell state or removes or creates a file, and runs nothing of the repository's:
 * - `echo`, `printf`, `cat`: print text (a file write is caught from the redirection, not the command);
 * - `test`, `[`, `[[`, `true`, `false`, `:`: conditions that run nothing;
 * - `export`, `unset`, `set`, `local`, `declare`, `readonly`, `shift`, `return`, `exit`: shell state;
 * - `trap`: registers a handler; quoted handler text is read as commands of its own, and an unquoted
 *   handler is inert only when it is `-` or a function the same text defines;
 * - `mktemp`, `mkdir`, `rm`, `chmod`: create, remove or mark a file;
 * - `read`, `umask`: read a line into variables, set the file-creation mask;
 * - `case`, `esac`, `for`, `in`, `select`, `fi`, `done`, `then`, `else`, `elif`, `do`,
 *   `while`, `until`, `}`, `{`, `;;`: shell syntax, whose bodies are read as commands of their own.
 * A function the same text defines is also inert at its call site, because its body is read.
 */
const INERT_COMMANDS = new Set([
    'echo',
    'printf',
    'cat',
    'test',
    '[',
    '[[',
    'true',
    'false',
    ':',
    'export',
    'unset',
    'set',
    'local',
    'declare',
    'readonly',
    'shift',
    'return',
    'exit',
    'trap',
    'read',
    'umask',
    'mktemp',
    'mkdir',
    'rm',
    'chmod',
    'case',
    'esac',
    'for',
    'in',
    'select',
    'fi',
    'done',
    'then',
    'else',
    'elif',
    'do',
    'while',
    'until',
    '}',
    '{',
    ';;'
]);
/** Wrappers that run nothing when no command follows them (`env` prints, `xargs` runs `echo`). */
const WRAPPERS_INERT_ALONE = new Set([
    'env',
    'time',
    'nohup',
    'exec',
    'command',
    'nice',
    'ionice',
    'timeout',
    'setsid',
    'stdbuf',
    'xargs',
    'sudo',
    'doas'
]);
/**
 * True when the words leave a dry-run flag switched on at the end: the last of several dry-run flags wins,
 * `--dry-run false` (or `0`, `no`, or a value the shell builds) and `--dry-run=<not true>` switch it off, and
 * `--no-dry-run` does too. Mirrors how `--ignore-scripts` is read.
 */
const isDryRun = ({ words, flags = new Set(['--dry-run']) }) => {
    let dry = false;
    for (let index = 0; index < words.length; index += 1) {
        // The shell removes a backslash before it passes a word on, so `\--no-dry-run` reaches npm as `--no-dry-run`.
        const token = (words[index] ?? '').replace(/\\(.)/g, '$1');
        // Fail closed: npm reads `--no-` prefixes case-insensitively, expands unique abbreviations and splits
        // `--flag=value`, so a flag word is a dry run only in the exact spellings below; any other flag that
        // names `dry`, or starts `--no-d`, switches it off.
        if (flags.has(token)) {
            const next = words[index + 1] ?? '';
            dry = !(IGNORE_SCRIPTS_OFF_VALUE.test(next) || isShellBuilt(next));
        }
        else if (/^--dry-run=["']?(?:true|1)["']?$/.test(token))
            dry = true;
        else if (token.startsWith('-') && (/dry/i.test(token) || /^--no-d/i.test(token)))
            dry = false;
    }
    return dry;
};
const classify = ({ words, dirs, depth = 0 }) => {
    if (depth > MAX_DEPTH)
        return tooDeepFacts();
    const [first = '', ...rest] = words;
    const name = stripVersion(basename(first));
    const inner = (next) => next.length === 0 ? noFacts() : classify({ words: next, dirs, depth: depth + 1 });
    /** A command that always runs something: its own facts, with `runsOther` forced on. */
    const alwaysRuns = (next) => ({
        ...inner(next),
        runsOther: true,
        allowedGlobal: false
    });
    if (PACKAGE_MANAGERS.has(name)) {
        const facts = classifyManager({ manager: name, rest, dirs, depth });
        // A path-prefixed manager (`./tools/npm`) is repository code that only carries the manager's name.
        return first.includes('/') ? { ...withoutAllowedGlobal(facts), runsOther: true } : facts;
    }
    if (BINARY_RUNNERS.has(name))
        return classifyExec({ rest, dirs, depth, runner: name });
    if (name === 'changeset' || name === 'changesets' || CHANGESETS_CLI.test(first)) {
        const publishes = isPublishWord(firstWord(rest) ?? '');
        return { ...noFacts(), publishes, livePublishes: publishes, runsOther: true };
    }
    if (PUBLISH_BINARIES.has(name)) {
        // A dry run or preview publishes nothing; any other form does.
        const dry = isDryRun({ words: rest, flags: DRY_RUN_FLAGS });
        return { ...noFacts(), publishes: !dry, livePublishes: !dry, runsOther: true };
    }
    if (DASH_DASH_WRAPPERS.has(name))
        return alwaysRuns(afterDashDash(rest));
    if (name === 'docker' || name === 'podman')
        return alwaysRuns(dockerCommand(rest));
    if (name === 'su' || name === 'script' || name === 'nix')
        return alwaysRuns(afterCommandFlag(rest));
    if (name === 'command' && (rest[0] === '-v' || rest[0] === '-V'))
        return noFacts();
    // `eval` runs text built at run time, which the check cannot read; its quoted strings are read as well.
    if (name === 'eval')
        return { ...noFacts(), runsCode: true, runsOther: true };
    if (name === 'corepack' && COREPACK_FETCH_SUBCOMMANDS.has(rest[0] ?? ''))
        return { ...noFacts(), runsCode: true, runsOther: true };
    if (name === 'corepack' && rest[0] === 'enable' && !first.includes('/'))
        return { ...noFacts(), runsOther: true, allowedGlobal: true };
    if (WRAPPER_VALUE_FLAGS.has(name) || name === 'corepack') {
        const next = wrappedCommand({ name, rest });
        if (next.length === 0)
            return { ...noFacts(), runsOther: !WRAPPERS_INERT_ALONE.has(name) };
        const facts = inner(next);
        // `env NAME=value npm install -g npm@x` sets a variable the check cannot read (for example a registry).
        const assigns = next[0] !== 'corepack' && rest.some((token) => ASSIGNMENT.test(token));
        // `corepack <manager> ...` runs the manager corepack pins, which is not the manager as written.
        return ARGUMENT_ADDING_WRAPPERS.has(name) || name === 'corepack' || assigns
            ? withoutAllowedGlobal(facts)
            : facts;
    }
    if (SHELL_NAMES.has(name)) {
        const command = shellCommandString(rest);
        // `bash script.sh` runs a file the check cannot read; `bash -c "<text>"` is read as that text.
        return command.length === 0 ? { ...noFacts(), runsOther: true } : inner(command);
    }
    if (name === 'find')
        return withoutAllowedGlobal(inner(findExecCommand(rest)));
    if (name === 'nx') {
        // Nx's documented publish form is `nx release publish`; its flags are skipped to reach the words.
        const [verb, action] = rest.filter((token) => !token.startsWith('-'));
        const publishes = verb === 'release' && action === 'publish';
        return {
            ...noFacts(),
            publishes,
            livePublishes: publishes && !isDryRun({ words: rest }),
            runsOther: true
        };
    }
    if (name === 'node') {
        const runs = !runsOwnActionScript(rest) && !onlyReportsVersion(rest);
        return { ...noFacts(), runsCode: runs, runsOther: runs };
    }
    if (name === 'make')
        return { ...noFacts(), runsCode: true, runsOther: true };
    // Anything else is code until proven inert: an unknown tool, a path, a variable or an expression.
    return { ...noFacts(), runsOther: first.includes('/') || !INERT_COMMANDS.has(first) };
};
/**
 * Stands in for a composite action's own directory in its shell text, so a
 * script the action ships can be told from a script of the repository that runs
 * it. Control characters are removed from input first, so it cannot be typed.
 */
const ACTION_PATH_MARK = '\u0001ACTIONPATH\u0001';
const CONTROL_MARK = /\u0001/g;
/** `node <script>` where the script sits inside the action's own directory (and does not climb out of it). */
const runsOwnActionScript = (rest) => {
    const script = firstWord(rest);
    return script !== undefined && script.startsWith(ACTION_PATH_MARK) && !script.includes('..');
};
const CHANGESETS_CLI = /^@changesets\/cli(?:@\S*)?$/;
/** `node --version` and the like print a string and run no repository code. */
const onlyReportsVersion = (rest) => rest.length === 1 && ['--version', '-v', '--help', '-h'].includes(rest[0] ?? '');
/** Install-style subcommands that add to the repository's dependencies, so their lifecycle hooks can run. */
const INSTALL_SUBCOMMANDS = new Set(['install', 'i', 'ci', 'add', 'install-test', 'it']);
const TEST_SUBCOMMANDS = new Set(['test', 't', 'install-test', 'it']);
/**
 * `rebuild` runs the install lifecycle scripts of every workspace package, like an install, and does not
 * honour the `--ignore-scripts` of an earlier install: `npm install --ignore-scripts && npm rebuild` runs them.
 */
/** The installs that add dependencies and nothing else; `install-test` also runs the tests. */
const CONFINED_INSTALLS = new Set(['install', 'i', 'ci', 'add']);
const REBUILD_SUBCOMMANDS = new Set(['rebuild', 'rb']);
const firstWord = (tokens) => tokens.find((t) => !t.startsWith('-'));
/** `<runner> [flags] <command ...>`: runs another command, which is repository code unless it only publishes. */
const classifyExec = ({ rest, dirs, depth, runner }) => {
    const own = runner === undefined ? [] : [runner];
    let index = 0;
    while (index < rest.length) {
        const token = rest[index] ?? '';
        if (token === '--') {
            index += 1;
            break;
        }
        if (!token.startsWith('-'))
            break;
        index += token === '--package' || token === '-p' ? 2 : 1;
    }
    const inner = rest.slice(index);
    if (inner.length === 0)
        return { ...noFacts(), runsCode: true, runsOther: true, registryRunners: own };
    const facts = classify({ words: inner, dirs, depth: depth + 1 });
    return {
        publishes: facts.publishes,
        livePublishes: facts.livePublishes,
        fileWrites: [],
        runsCode: !facts.publishes || facts.tooDeep === true,
        runsOther: true,
        runsOtherCode: false,
        scripts: facts.scripts,
        registryRunners: [...own, ...facts.registryRunners],
        runnerSites: [],
        npmUpgrades: [],
        ...(facts.tooDeep ? { tooDeep: true } : {})
    };
};
const classifyManager = (params) => {
    const facts = classifyManagerWords(params);
    return {
        ...facts,
        livePublishes: facts.publishes && !isDryRun({ words: params.rest })
    };
};
const classifyManagerWords = ({ manager, rest, dirs, depth }) => {
    // Every package-manager command may run code; only a confined install (and `config get`) clears it below.
    const facts = { ...noFacts(), runsOther: true };
    const flagDirs = [];
    const filters = [];
    const unmodelled = [];
    let rootAdded = false;
    let recursive = false;
    let ifPresent = false;
    let wide = false;
    /** Past `--` every word belongs to the command the manager runs, so none of it selects packages or sets a flag of the manager's. */
    let pastDashes = false;
    const words = [];
    let global = false;
    let ignoreScripts = false;
    let ignorePnpmfile = false;
    let pnpmfileOverridden = false;
    let overridden = false;
    let subIndex = -1;
    for (let index = 0; index < rest.length; index += 1) {
        const token = rest[index] ?? '';
        if (token === '--' && words.length > 0) {
            pastDashes = true;
            continue;
        }
        if (token.startsWith('-') && pastDashes) {
            // An argument for the script: not a selection, a directory or `--if-present`. A word that follows is still a word.
            if (IGNORE_SCRIPTS_FLAG.test(token))
                ignoreScripts = true;
            if (IGNORE_SCRIPTS_OVERRIDE_FLAG.test(token))
                overridden = true;
            continue;
        }
        if (token.startsWith('-')) {
            const [flag = '', inline] = token.split('=', 2);
            if (WIDE_FLAGS.has(flag) || (flag === '-w' && manager === 'npm') || flag === '--workspace')
                wide = true;
            if (IGNORE_SCRIPTS_FLAG.test(token))
                ignoreScripts = true;
            if (IGNORE_SCRIPTS_OVERRIDE_FLAG.test(token))
                overridden = true;
            if (IGNORE_PNPMFILE_FLAG.test(token))
                ignorePnpmfile = true;
            if (IGNORE_PNPMFILE_OVERRIDE_FLAG.test(token))
                pnpmfileOverridden = true;
            // `--ignore-scripts false` as two words turns the flag off in npm and pnpm; a value that is not a
            // plain word (`$X`, a substitution) is not known to be `true`, so it is read too.
            if (token === '--ignore-pnpmfile') {
                const next = rest[index + 1] ?? '';
                if (IGNORE_SCRIPTS_OFF_VALUE.test(next) || isShellBuilt(next))
                    pnpmfileOverridden = true;
            }
            if (token === '--ignore-scripts') {
                const next = rest[index + 1] ?? '';
                if (IGNORE_SCRIPTS_OFF_VALUE.test(next) || isShellBuilt(next))
                    overridden = true;
            }
            if (flag === '-g' || flag === '--global' || (flag === '--location' && inline === 'global'))
                global = true;
            let value = inline;
            if (inline === undefined && flagTakesValue({ manager, flag })) {
                value = rest[index + 1];
                index += 1;
            }
            if (DIR_FLAGS.has(flag) && value !== undefined)
                flagDirs.push(value);
            if (manager === 'pnpm') {
                if ((flag === '--filter' || flag === '-F') && value !== undefined)
                    filters.push(unquote(value));
                if (flag === '-r' || flag === '--recursive')
                    recursive = true;
                // Forms that pick packages in ways the check does not model: every package is read.
                if (flag === '--filter-prod' || flag === '-w' || flag === '--workspace-root')
                    unmodelled.push(token);
            }
            if (manager === 'npm' && (flag === '--workspace' || flag === '-w') && value !== undefined)
                filters.push(unquote(value));
            if ((manager === 'npm' || manager === 'pnpm') && INCLUDE_ROOT_SETTING.test(token))
                rootAdded = true;
            if (flag === '--if-present')
                ifPresent = true;
            continue;
        }
        // A function's forwarded arguments (`pnpm "$@" install`) are the caller's flags, not a subcommand.
        if (/^["']?\$[@*]["']?$/.test(token))
            continue;
        if (words.length === 0)
            subIndex = index;
        words.push(token);
    }
    const [rawSub, second, third] = words;
    const sub = rawSub !== undefined && manager === 'npm' ? canonicalNpmSub(rawSub) : rawSub;
    // An install that says both "ignore scripts" and "do not" is read: it is not known which one wins.
    if (overridden)
        ignoreScripts = false;
    const where = [...flagDirs, ...dirs];
    // Which workspace packages a script reference names, kept apart from `wide` so the lookup can resolve it.
    // `--if-present` is carried as `ifPresent`: it makes a script optional only where the lookup is exact.
    const selection = {
        ...(filters.length > 0 ? { filters } : {}),
        ...(filters.length > 0 && manager === 'npm' ? { filterKind: 'npm' } : {}),
        ...(recursive ? { recursive } : {}),
        ...(unmodelled.length > 0 ? { unmodelled } : {}),
        ...(rootAdded ? { rootAdded } : {})
    };
    const isPublish = publishWordTest(manager);
    if (sub === undefined) {
        // A bare `yarn` installs dependencies, and with them runs the lifecycle scripts of every workspace package.
        facts.runsCode = manager === 'yarn';
        // Yarn runs the repository's own `yarnPath` release and plugins on every command, so it is never confined.
        facts.runsOther = true;
        if (manager === 'yarn' && !ignoreScripts)
            for (const name of ['install', 'prepare'])
                facts.scripts.push({ name, optional: true, dirs: where, wide: true });
        return facts;
    }
    if (sub === 'foreach' || sub === 'workspaces')
        wide = true;
    // `lerna run <script>` runs the script in every package that defines it; a lerna root usually defines none.
    if (manager === 'lerna' && sub === 'run')
        wide = true;
    // `npm config get` and `list` only read settings; any other form (`set`, in any flag order) can write the token to a file.
    if (sub === 'config' && (manager === 'npm' || manager === 'pnpm')) {
        facts.runsOther = !['get', 'list', 'ls'].includes(second ?? '');
        return facts;
    }
    if (isPublish(sub)) {
        facts.publishes = true;
        return facts;
    }
    if (WRAPPING_SUBCOMMANDS.has(sub) && words.slice(1).some(isPublish)) {
        facts.publishes = true;
        return facts;
    }
    if (RUN_SUBCOMMANDS.has(sub)) {
        if (second !== undefined) {
            facts.scripts.push({
                name: second,
                dirs: where,
                wide,
                ...selection,
                ...(ifPresent ? { ifPresent } : {})
            });
            facts.runsCode = CODE_SCRIPTS.test(second);
        }
        return facts;
    }
    if (sub === 'workspace' && second !== undefined && third !== undefined) {
        // `yarn workspace <package> <script>` and `yarn workspace <package> run <script>` run in that package.
        const script = third === 'run' ? words[3] : third;
        if (script !== undefined) {
            // Without `run` the word may be a package binary (`yarn workspace infra cdk deploy`), as with `yarn <word>`.
            const bare = third !== 'run';
            facts.scripts.push({
                name: script,
                dirs: where,
                wide: true,
                filters: [unquote(second)],
                filterKind: 'yarn',
                ...(bare ? { bare } : {})
            });
            facts.runsCode = CODE_SCRIPTS.test(script);
            if (bare) {
                const ran = classify({ words: words.slice(2), dirs: where, depth: depth + 1 });
                if (ran.publishes)
                    facts.publishes = true;
                facts.registryRunners.push(...ran.registryRunners);
                if (ran.tooDeep) {
                    facts.tooDeep = true;
                    facts.runsCode = true;
                }
            }
        }
        return facts;
    }
    const creator = registryRunner({
        manager,
        sub,
        ...(second === undefined ? {} : { arg: second })
    });
    if (creator !== undefined && (sub === 'create' || sub === 'init')) {
        facts.runsCode = true;
        facts.registryRunners.push(creator);
        return facts;
    }
    if (EXEC_SUBCOMMANDS.has(sub) || (manager === 'npm' && sub === 'exe')) {
        const runner = registryRunner({ manager, sub });
        return classifyExec({
            rest: rest.slice(subIndex + 1),
            dirs: where,
            depth,
            ...(runner === undefined ? {} : { runner })
        });
    }
    // `yarn global add <package>` installs a package and runs its lifecycle scripts.
    if (sub === 'global') {
        facts.runsCode = true;
        return facts;
    }
    // `pnpm fetch` downloads the lockfile's packages to the store ahead of an install.
    if (manager === 'pnpm' && sub === 'fetch') {
        facts.runsCode = true;
        return facts;
    }
    // `pnpm self-update` and `pnpm env use|add` download a pnpm or a Node the repository did not vouch for.
    if (manager === 'pnpm' &&
        (sub === 'self-update' || (sub === 'env' && (second === 'use' || second === 'add')))) {
        facts.runsCode = true;
        return facts;
    }
    // `npm link` installs the working directory's package globally, which runs its lifecycle scripts.
    if (manager === 'npm' && (sub === 'link' || sub === 'ln') && !ignoreScripts) {
        facts.runsCode = true;
        return facts;
    }
    if (global && GLOBAL_CHANGE_SUBCOMMANDS.has(sub)) {
        if (manager === 'npm' && rest.some((word) => /^npm(?:@|$)/.test(word)))
            facts.npmUpgradeAttempt = true;
        if (manager === 'npm' && isExactNpmSelfUpgrade(rest)) {
            facts.allowedGlobal = true;
            facts.npmSelfUpgrade = true;
        }
        // Any other global install runs the installed package's own lifecycle scripts.
        else
            facts.runsCode = true;
        return facts;
    }
    if (CODE_SUBCOMMANDS.has(sub) || CODE_SCRIPTS.test(sub)) {
        facts.runsCode = true;
        // An install that reads neither lifecycle scripts nor (for pnpm) the pnpmfile cannot reach the token.
        // Only npm and pnpm are known to honour that; any other manager is never confined.
        if (CONFINED_INSTALLS.has(sub) &&
            ignoreScripts &&
            (manager === 'npm' || (manager === 'pnpm' && ignorePnpmfile && !pnpmfileOverridden)))
            facts.runsOther = false;
        const hooks = [
            ...(TEST_SUBCOMMANDS.has(sub) ? ['test'] : []),
            // `--ignore-scripts` (or its environment form) means the install runs no lifecycle script at all.
            ...((INSTALL_SUBCOMMANDS.has(sub) || REBUILD_SUBCOMMANDS.has(sub)) && !ignoreScripts
                ? ['install', 'prepare']
                : []),
            ...(!INSTALL_SUBCOMMANDS.has(sub) &&
                !TEST_SUBCOMMANDS.has(sub) &&
                !REBUILD_SUBCOMMANDS.has(sub) &&
                manager !== 'npm'
                ? [sub]
                : [])
        ];
        // A root install runs the install-time scripts (`preinstall`, `install`, `postinstall`, `prepare`) of
        // every workspace package, not only the root's, so those lookups are wide.
        for (const name of hooks)
            facts.scripts.push({
                name,
                optional: true,
                dirs: where,
                wide: wide || INSTALL_SUBCOMMANDS.has(sub) || REBUILD_SUBCOMMANDS.has(sub),
                // An install reads every package's lifecycle scripts whatever it selects, so only a script run by name is narrowed.
                ...(INSTALL_SUBCOMMANDS.has(sub) || REBUILD_SUBCOMMANDS.has(sub) ? {} : selection)
            });
        return facts;
    }
    const known = BUILTIN_COMMANDS.has(sub) || RUN_SUBCOMMANDS.has(sub) || EXEC_SUBCOMMANDS.has(sub);
    // npm and lerna take no bare script or binary name, so a word before `publish` can only be the
    // value of a flag this parser does not know (`npm --tag beta publish`); `publish` still publishes.
    if (!known && (manager === 'npm' || manager === 'lerna') && words.some(isPublish)) {
        facts.publishes = true;
        return facts;
    }
    // `pnpm <script>` and `yarn <script>` run a package script by name, or a package binary of that
    // name; `pnpm wrangler publish` publishes with wrangler, not with the package manager.
    if ((manager === 'pnpm' || manager === 'yarn') && !BUILTIN_COMMANDS.has(sub)) {
        facts.scripts.push({
            name: sub,
            dirs: where,
            wide,
            bare: true,
            ...selection,
            ...(ifPresent ? { ifPresent } : {})
        });
        const ran = classify({ words, dirs: where, depth: depth + 1 });
        if (ran.publishes)
            facts.publishes = true;
        facts.registryRunners.push(...ran.registryRunners);
        if (ran.tooDeep) {
            facts.tooDeep = true;
            facts.runsCode = true;
        }
    }
    return facts;
};
/**
 * True when `pnpm install <args>` is a confined install: scripts and the pnpmfile are off and nothing
 * later switches either back on. This is the same test a `run:` line gets, applied to the argument list
 * of `pnpm/action-setup`'s `run_install`, so the two cannot disagree on an override spelling.
 */
const pnpmInstallIsConfined = (args) => !classifyManagerWords({ manager: 'pnpm', rest: ['install', ...args], dirs: [], depth: 0 })
    .runsOther;
const HEREDOC_OPERATOR = /<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([A-Za-z0-9_.-]+))/y;
const SHELL_RECEIVER = /^\s*(?:sudo\s+)?(?:bash|sh|zsh|dash|ksh)(?![\w-])/;
const PIPED_TO_SHELL = /\|\s*(?:sudo\s+)?(?:bash|sh|zsh|dash|ksh)(?![\w-])/;
/** Substitutions nested deeper than this are kept as one piece of text rather than split further. */
const MAX_SPLIT_DEPTH = 8;
/** Index just past the `)` that closes a `$(` opened before `start`, counting nested parentheses. */
const closeParen = (text, start) => {
    let depth = 1;
    for (let at = start; at < text.length; at += 1) {
        const char = text[at];
        if (char === '\\')
            at += 1;
        else if (char === '(')
            depth += 1;
        else if (char === ')' && --depth === 0)
            return at + 1;
    }
    return text.length;
};
const splitOnce = ({ text, prose, literal, depth }) => {
    const segments = [];
    const heredocs = [];
    let current = '';
    let quote;
    let quoteAt = -1;
    let lineStart = 0;
    /** Open parentheses: a subshell that starts a command, or a command substitution. */
    const parens = [];
    const push = () => {
        if (current.trim() !== '')
            segments.push(current);
        current = '';
    };
    /** Substitutions inside double quotes still run, so their text is read as commands of its own. */
    const nested = (inner) => {
        if (depth >= MAX_SPLIT_DEPTH)
            segments.push(inner);
        else
            segments.push(...splitSegments({ text: inner, prose, depth: depth + 1 }));
    };
    let at = 0;
    while (at < text.length) {
        const char = text[at] ?? '';
        if (quote === "'") {
            current += char;
            if (char === "'")
                quote = undefined;
            at += 1;
            continue;
        }
        if (quote === '"') {
            if (char === '\\') {
                current += char + (text[at + 1] ?? '');
                at += 2;
            }
            else if (char === '"') {
                quote = undefined;
                current += char;
                at += 1;
            }
            else if (char === '`') {
                const close = text.indexOf('`', at + 1);
                const stop = close < 0 ? text.length : close;
                nested(text.slice(at + 1, stop));
                current += text.slice(at, stop + 1);
                at = stop + 1;
            }
            else if (char === '$' && text[at + 1] === '(') {
                const stop = closeParen(text, at + 2);
                nested(text.slice(at + 2, Math.max(at + 2, stop - 1)));
                current += text.slice(at, stop);
                at = stop;
            }
            else {
                current += char;
                at += 1;
            }
            continue;
        }
        if (char === '\\') {
            current += char + (text[at + 1] ?? '');
            at += 2;
            continue;
        }
        if ((char === '"' || char === "'") && !literal.has(at)) {
            quote = char;
            quoteAt = at;
            current += char;
            at += 1;
            continue;
        }
        if (char === '\n') {
            const line = text.slice(lineStart, at);
            const piped = PIPED_TO_SHELL.test(line);
            push();
            at += 1;
            lineStart = at;
            // Heredoc bodies are text. A body handed to a shell is a script, so it is read as commands.
            for (const heredoc of heredocs.splice(0)) {
                const body = [];
                while (at < text.length) {
                    const end = text.indexOf('\n', at);
                    const next = end < 0 ? text.length : end;
                    const bodyLine = text.slice(at, next);
                    at = Math.min(text.length, next + 1);
                    if (bodyLine.trim() === heredoc.word)
                        break;
                    body.push(bodyLine);
                }
                lineStart = at;
                if (heredoc.executes || piped)
                    nested(body.join('\n'));
            }
            continue;
        }
        if (char === '<' && text[at + 1] === '<' && text[at + 2] !== '<' && text[at - 1] !== '<') {
            HEREDOC_OPERATOR.lastIndex = at;
            const match = HEREDOC_OPERATOR.exec(text);
            if (match !== null) {
                heredocs.push({
                    word: match[2] ?? match[3] ?? match[4] ?? '',
                    executes: SHELL_RECEIVER.test(current)
                });
                current += match[0];
                at += match[0].length;
                continue;
            }
        }
        if (char === '`' && !prose) {
            push();
            at += 1;
            continue;
        }
        if ((char === '$' || char === '<' || char === '>') && text[at + 1] === '(') {
            push();
            parens.push('substitution');
            at += 2;
            continue;
        }
        // A `(` that begins a command opens a subshell; its closing parenthesis is kept as a marker segment so a
        // `cd` inside it can be undone there.
        if (char === '(' && !prose && current.trim() === '') {
            parens.push('subshell');
            current += char;
            at += 1;
            continue;
        }
        if (char === ')') {
            push();
            if (parens.pop() === 'subshell')
                segments.push(SUBSHELL_END);
            at += 1;
            continue;
        }
        if (char === ';') {
            push();
            at += 1;
            continue;
        }
        if (char === '&') {
            const next = text[at + 1];
            // `2>&1`, `>&2` and `&>file` are redirections, not a command separator.
            if (next !== '&' && (text[at - 1] === '>' || text[at - 1] === '<' || next === '>')) {
                current += char;
                at += 1;
                continue;
            }
            push();
            at += next === '&' ? 2 : 1;
            continue;
        }
        if (char === '|') {
            push();
            at += text[at + 1] === '|' || text[at + 1] === '&' ? 2 : 1;
            continue;
        }
        current += char;
        at += 1;
    }
    push();
    return quote === undefined ? { segments } : { segments, unbalancedAt: quoteAt };
};
/**
 * Splits shell text into commands at newlines and the usual command separators (`;`, `&`, `&&`, `|`,
 * `||`, `|&`, `$(`, `)`, a backtick). A separator inside single or double quotes does not split, and a
 * heredoc body is text, not commands. An apostrophe that is never closed (prose such as `don't`) is read
 * as a plain character and the text is split again, so one stray quote cannot hide the rest of the text.
 * `prose` leaves backticks alone: in a sentence they mark code, not a command substitution.
 */
const splitSegments = ({ text, prose, depth = 0 }) => {
    const literal = new Set();
    let result = splitOnce({ text, prose, literal, depth });
    for (let attempt = 0; attempt < 3 && result.unbalancedAt !== undefined; attempt += 1) {
        literal.add(result.unbalancedAt);
        result = splitOnce({ text, prose, literal, depth });
    }
    return result.segments;
};
/** The contents of each quoted string in a command, for commands that take their own command as a string. */
const quotedStrings = (segment) => {
    const found = [];
    let at = 0;
    while (at < segment.length) {
        const char = segment[at];
        if (char === '\\') {
            at += 2;
            continue;
        }
        if (char !== '"' && char !== "'") {
            at += 1;
            continue;
        }
        let end = at + 1;
        while (end < segment.length && segment[end] !== char)
            end += char === '"' && segment[end] === '\\' ? 2 : 1;
        const inner = segment.slice(at + 1, Math.min(end, segment.length));
        found.push(char === '"' ? inner.replace(/\\(["\\$`])/g, '$1') : inner);
        at = end + 1;
    }
    return found;
};
/** True when a word before the first quoted string names a command that runs a string as shell. */
const takesCommandStrings = (segment) => {
    for (const token of segment.trim().split(/\s+/)) {
        if (token.startsWith('"') || token.startsWith("'"))
            return false;
        if (STRING_RUNNERS.has(stripVersion(basename(token))))
            return true;
    }
    return false;
};
const HARMLESS_REDIRECT_TARGET = /^\$\{?GITHUB_STEP_SUMMARY\}?$|^\/dev\/(?:null|stderr|stdout)$/;
/**
 * The files an unquoted `>`, `>>`, `>|` or `&>` in the command writes to, other than `/dev/null`,
 * stderr, stdout or the step summary. A descriptor copy (`2>&1`) and a process substitution (`>(`) are not files.
 */
const redirectTargets = (segment) => {
    const targets = [];
    let quote = '';
    for (let at = 0; at < segment.length; at += 1) {
        const char = segment[at] ?? '';
        if (quote !== '') {
            if (char === '\\' && quote === '"')
                at += 1;
            else if (char === quote)
                quote = '';
            continue;
        }
        if (char === '\\')
            at += 1;
        else if (char === '"' || char === "'")
            quote = char;
        else if (char === '>') {
            let end = at + 1;
            if (segment[end] === '>' || segment[end] === '|')
                end += 1;
            if (segment[end] === '(') {
                at = end;
                continue;
            }
            if (segment[end] === '&') {
                // `>&2` and `>&-` copy or close a descriptor; `>& file` and `>&file` write stdout and stderr to a file.
                let probe = end + 1;
                while (segment[probe] === ' ' || segment[probe] === '\t')
                    probe += 1;
                let word = '';
                while (probe < segment.length && !/\s/.test(segment[probe] ?? ''))
                    word += segment[probe++];
                if (/^(?:\d+-?|-)$/.test(word)) {
                    at = end;
                    continue;
                }
                end += 1;
            }
            while (segment[end] === ' ' || segment[end] === '\t')
                end += 1;
            let target = '';
            while (end < segment.length && !/\s/.test(segment[end] ?? ''))
                target += segment[end++];
            if (!HARMLESS_REDIRECT_TARGET.test(unquote(target)))
                targets.push(unquote(target));
            at = end;
        }
    }
    return targets;
};
/** Names a text defines as shell functions (`name() {`, `function name`), which are inert where called: their bodies are read as commands. */
const definedFunctions = (text) => {
    const names = new Set();
    const patterns = [
        /(?:^|[\n;&|{(])[ \t]*(?:function[ \t]+)?([A-Za-z_][\w:.-]*)[ \t]*\([ \t]*\)/g,
        /(?:^|[\n;&|{(])[ \t]*function[ \t]+([A-Za-z_][\w:.-]*)/g
    ];
    for (const pattern of patterns)
        for (const match of text.matchAll(pattern)) {
            const name = match[1] ?? '';
            if (!PACKAGE_MANAGERS.has(name) && !BINARY_RUNNERS.has(name))
                names.add(name);
        }
    return names;
};
/** Words that may stand before `trap` without changing that it is the command: wrappers, keywords, `!` and a brace or paren. */
const TRAP_PREFIX = new Set([
    'command',
    'builtin',
    'time',
    'exec',
    'env',
    'nohup',
    '!',
    '{',
    '(',
    ...SHELL_KEYWORDS
]);
/**
 * True when a command is a `trap` whose handler may run code the check does not read. `trap` is found
 * through quoting, a backslash, and wrappers; the handler is inert only when it is `-`, an empty string,
 * a function the text defines, or one whole quoted literal with no substitution or variable (its text is
 * read as commands elsewhere). Anything else fails closed.
 */
const trapHandlerIsRisky = ({ segment, functions }) => {
    const raw = splitWords(segment.trim());
    const bare = (word) => word.replace(/["'\\]/g, '');
    let at = 0;
    while (at < raw.length) {
        const word = raw[at] ?? '';
        // A `trap` glued to an opening parenthesis or brace (`(trap`) is still the command; the glued form
        // then fails the exact-spelling test below.
        if (bare(word).replace(/^[({]+/, '') === 'trap')
            break;
        if (!(ASSIGNMENT.test(word) || TRAP_PREFIX.has(bare(word)) || /^[({]/.test(word)))
            return false;
        at += 1;
    }
    if (at >= raw.length)
        return false;
    // A `trap` written with quotes or a backslash is not seen by the readers of quoted command strings.
    if (raw[at] !== 'trap')
        return true;
    // The handler is the next shell word, which may hold spaces inside quotes.
    const readWord = (from) => {
        let out = '';
        let quote = '';
        let i = from;
        while (i < rest.length && /\s/.test(rest[i] ?? ''))
            i += 1;
        for (; i < rest.length; i += 1) {
            const ch = rest[i] ?? '';
            if (quote === '' && /\s/.test(ch))
                break;
            if (quote === '' && (ch === '"' || ch === "'"))
                quote = ch;
            else if (quote === ch)
                quote = '';
            else if (ch === '\\' && quote !== "'") {
                out += ch + (rest[i + 1] ?? '');
                i += 1;
                continue;
            }
            out += ch;
        }
        return out;
    };
    const rest = raw.slice(at + 1).join(' ');
    let handler = readWord(0);
    if (handler === '--')
        handler = readWord(rest.indexOf('--') + 2);
    if (handler === '' || handler === '-' || handler === '-p' || handler === '-l')
        return false;
    if (functions.has(handler))
        return false;
    return !(/^'[^']*'$/.test(handler) || /^"[^"$`\\]*"$/.test(handler));
};
const CASE_OPEN = /(?:^|[;&|\s])case\s.*\sin(?:\s|$)/;
const CASE_CLOSE = /(?:^|[;\s])esac\b/;
const CASE_PATTERN = /^[ \t]*\(?[\w.*?[\]"'$@:/=-]+(?:[ \t]*\|[ \t]*[\w.*?[\]"'$@:/=-]+)*\)[ \t]*/;
/** Drops the `pattern)` label of each `case` arm, so a pattern word is not read as a command. Only inside `case ... esac`. */
const stripCasePatterns = (text) => {
    let depth = 0;
    return text
        .split('\n')
        .map((line) => {
        const labelled = depth > 0 ? line.replace(CASE_PATTERN, '') : line;
        if (CASE_OPEN.test(line))
            depth += 1;
        if (CASE_CLOSE.test(line))
            depth = Math.max(0, depth - 1);
        return labelled;
    })
        .join('\n');
};
/**
 * Reads normalized shell text command by command. `baseDirs` are the directories
 * the step already runs in (its `working-directory`); a `cd` earlier in the same
 * text adds to them. `prose` is for a text that is mostly a sentence (a pull-request body): its
 * backticks mark code rather than run it.
 */
const shell_commands_analyzeShell = ({ text, baseDirs = [], actionPathVars, prose = false, depth = 0, publishingScript, unplacedWhy, alsoDirs, workspaceIsRoot = true, foreignDirs = [] }) => {
    if (depth > MAX_DEPTH)
        return tooDeepFacts();
    const facts = noFacts();
    // The directories the text runs in, composed from `baseDirs` and every `cd` so far, and why they are not known exactly.
    let where = baseDirs;
    let whereWhy = unplacedWhy;
    /** Every literal `cd` target seen, as written and composed: where a `cd` the check cannot follow may have led. */
    const seen = new Set(alsoDirs ?? []);
    /** The last literal `cd` target as written: where a plain `cd` reading would look, whatever else the check follows. */
    let lastWritten;
    const dirStack = [];
    const subshells = [];
    let source = text.replace(CONTROL_MARK, '');
    if (actionPathVars !== undefined) {
        const names = ['GITHUB_ACTION_PATH', ...actionPathVars].map((n) => n.replace(/[^A-Za-z0-9_]/g, ''));
        source = source.replace(/\$\{\{\s*github\.action_path\s*\}\}/g, ACTION_PATH_MARK);
        for (const name of names)
            source = source.replace(new RegExp(`\\$(?:\\{${name}\\}|${name}(?![A-Za-z0-9_]))`, 'g'), ACTION_PATH_MARK);
    }
    const normalized = stripCasePatterns(normalizeShell(source));
    const functions = definedFunctions(normalized);
    const readSegment = (segment) => {
        const { words, prefixed } = commandWords(segment);
        if (words.length === 0)
            return;
        if (words[0] === 'cd' || words[0] === 'pushd' || words[0] === 'popd') {
            const next = changeDirectory({ words, segment, where, workspaceIsRoot, foreignDirs });
            for (const dir of next.literals)
                seen.add(dir);
            const [written] = next.literals;
            if (written !== undefined)
                lastWritten = written;
            if (words[0] === 'pushd')
                dirStack.push({ where, why: whereWhy });
            if (words[0] === 'popd') {
                const back = dirStack.pop();
                if (back === undefined)
                    whereWhy ??= CD_UNKNOWN;
                else {
                    where = back.where;
                    whereWhy = back.why;
                }
                return;
            }
            if (next.where === undefined)
                whereWhy ??= next.why;
            else {
                where = next.where;
                // A `cd` to the workspace root is absolute: whatever an earlier `cd` left unknown no longer matters.
                if (next.reset === true)
                    whereWhy = undefined;
            }
            return;
        }
        const dirs = where;
        const head = (words[0] ?? '').replace(/\(\)?$/, '');
        if (functions.has(head))
            return;
        const found = classify({ words, dirs });
        // A directory flag (`--prefix`, `-C`, `--dir`, `--cwd`) that points into another repository's checkout.
        for (const script of found.scripts)
            if (script.dirs.some((dir) => isForeignDirectory({ dir, foreignDirs })))
                script.unplaced ??= FOREIGN_CHECKOUT;
        // A directory the check cannot follow must never read less than a plain `cd` would: the literal targets,
        // the step's own directory and the root are all read for a publish, and only the notice stays inexact.
        if (whereWhy !== undefined)
            for (const script of found.scripts) {
                script.unplaced ??= whereWhy;
                script.dirs = [
                    ...new Set([
                        ...script.dirs,
                        ...(lastWritten === undefined ? [] : [lastWritten]),
                        ...baseDirs
                    ])
                ];
                script.alsoDirs = [...new Set([...(script.alsoDirs ?? []), ...seen, ...baseDirs, '.'])];
            }
        // A variable set in front of the command (a registry, a config path) is not read, so nothing is allowed.
        if (prefixed && words[0] !== 'corepack')
            Object.assign(found, withoutAllowedGlobal(found));
        if (found.npmUpgradeAttempt === true)
            found.npmUpgrades.push({ command: segment.trim(), allowed: found.npmSelfUpgrade === true });
        if (trapHandlerIsRisky({ segment, functions }))
            found.runsOther = true;
        found.runsOtherCode =
            found.runsOther &&
                found.allowedGlobal !== true &&
                !found.publishes &&
                !(publishingScript !== undefined &&
                    found.scripts.length > 0 &&
                    found.scripts.every(publishingScript));
        if (!PACKAGE_MANAGERS.has(stripVersion(basename(head))))
            found.fileWrites.push(...redirectTargets(segment));
        merge(facts, found);
        for (const runner of found.registryRunners)
            facts.runnerSites.push({ runner, segment });
        if (takesCommandStrings(segment))
            for (const inner of quotedStrings(segment))
                merge(facts, shell_commands_analyzeShell({
                    text: inner,
                    baseDirs: dirs,
                    prose: false,
                    depth: depth + 1,
                    workspaceIsRoot,
                    foreignDirs,
                    ...(whereWhy === undefined ? {} : { unplacedWhy: whereWhy, alsoDirs: [...seen] })
                }));
    };
    for (const segment of splitSegments({ text: normalized, prose })) {
        // A subshell's `cd` ends with it: the directory is put back at the closing parenthesis.
        if (segment === SUBSHELL_END) {
            const outer = subshells.pop();
            if (outer !== undefined) {
                where = outer.where;
                whereWhy = outer.why;
            }
            continue;
        }
        if (/^\s*\(/.test(segment))
            subshells.push({ where, why: whereWhy });
        readSegment(segment);
    }
    return facts;
};
/** A marker segment that stands for the closing parenthesis of a subshell. */
const SUBSHELL_END = '\u0000)';
/** A `cd` whose target is not a plain path (`cd -`, `cd "$DIR"`, no argument): every candidate directory is still read. */
const CD_UNKNOWN = 'a cd the check cannot follow exactly';
/** A `cd` in a condition or loop: it may not have run, so an inner script's absence is not judged from the directories read. */
const CD_CONDITIONAL = 'a cd in a condition or loop, which may not have run';
const FOREIGN_CHECKOUT = "another repository's checkout";
/** True when `dir` is, or lies under, a directory where the job checked out another repository. */
const isForeignDirectory = ({ dir, foreignDirs }) => {
    if (foreignDirs.length === 0)
        return false;
    const rooted = WORKSPACE_ROOT.exec(dir);
    const normal = external_node_path_namespaceObject.posix.normalize(rooted === null ? dir : (rooted[1] ?? '.'));
    return foreignDirs.some((foreign) => normal === foreign || normal.startsWith(`${foreign}/`));
};
/** A command that only runs when an earlier one succeeded or a loop body: a `cd` there may or may not have happened. */
const CONDITIONAL_HEADS = new Set(['if', 'elif', 'then', 'else', 'do', 'while', 'until']);
/**
 * The directories after `cd <dir>` (or `pushd <dir>`) from `where`, composed with the directory it
 * starts in, or the reason they are not known: no argument, `-`, a variable, `~`, a pattern, an absolute
 * path, a `cd` inside a condition or loop, or one that leaves the repository.
 */
const changeDirectory = ({ words, segment, where, workspaceIsRoot, foreignDirs }) => {
    if (words[0] === 'popd')
        return { why: CD_UNKNOWN, literals: [] };
    const first = segment
        .trim()
        .replace(/^[({]+\s*/, '')
        .split(/\s+/)[0] ?? '';
    const conditional = CONDITIONAL_HEADS.has(first);
    const args = withoutRedirections(words.slice(1)).filter((word) => word !== '--' && !/^-[PLe@]+$/.test(word));
    const [target, ...extra] = args;
    if (target === undefined || extra.length > 0 || target === '-')
        return { why: CD_UNKNOWN, literals: [] };
    const rooted = WORKSPACE_ROOT.exec(target);
    const plain = rooted === null ? target : (rooted[1] ?? '.');
    if (/[$`~*?[\]{}\\]/.test(plain) || external_node_path_namespaceObject.posix.isAbsolute(plain))
        return { why: CD_UNKNOWN, literals: [] };
    // `$GITHUB_WORKSPACE` is the repository root unless a checkout path moved the repository below it.
    if (rooted !== null && !workspaceIsRoot)
        return { why: CD_UNKNOWN, literals: [] };
    const bases = rooted !== null ? ['.'] : where.length === 0 ? ['.'] : where;
    const composed = bases.map((dir) => external_node_path_namespaceObject.posix.normalize(external_node_path_namespaceObject.posix.join(dir, plain)));
    if (composed.some((dir) => dir === '..' || dir.startsWith('../')))
        return { why: CD_UNKNOWN, literals: [] };
    const literals = [...new Set([external_node_path_namespaceObject.posix.normalize(plain), ...composed])];
    // Another repository's package.json files are not in this tree: the directory is entered but never looked up.
    if (composed.some((dir) => isForeignDirectory({ dir, foreignDirs })))
        return { why: FOREIGN_CHECKOUT, literals };
    // A `cd` in a condition or loop may or may not have happened: its target is read, but not followed.
    if (conditional)
        return { why: CD_CONDITIONAL, literals };
    return { where: composed, literals, ...(rooted === null ? {} : { reset: true }) };
};
/** `$GITHUB_WORKSPACE`, `${GITHUB_WORKSPACE}` or `${{ github.workspace }}`, with an optional path below it. */
const WORKSPACE_ROOT = /^(?:\$\{\{\s*github\.workspace\s*\}\}|\$GITHUB_WORKSPACE(?![A-Za-z0-9_])|\$\{GITHUB_WORKSPACE\})(?:\/+(.*))?$/;
/** Words of a `cd` without its redirections (`> /dev/null`, `2>&1`, `&>file`), whose targets are not directories. */
const withoutRedirections = (args) => {
    const kept = [];
    for (let index = 0; index < args.length; index += 1) {
        const word = args[index] ?? '';
        const redirect = /^(?:[0-9]*|&)(?:>>?|<|>&|>\|)(.*)$/.exec(word);
        if (redirect === null)
            kept.push(word);
        // An operator given as its own word takes the next word as its target.
        else if ((redirect[1] ?? '') === '')
            index += 1;
    }
    return kept;
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/package-scripts.ts





const MAX_PACKAGE_JSON_BYTES = 1_000_000;
const MAX_WORKSPACE_YAML_BYTES = 1_000_000;
const MAX_WALK_DEPTH = 5;
const MAX_WALK_DIRECTORIES = 400;
/** Directories one workspace glob may visit before the check stops resolving it. */
const MAX_GLOB_VISITS = 2000;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git']);
const PLAIN_PATH = /^[A-Za-z0-9_./@+-]+$/;
const WALK_LIMIT = `the package walk reached its limit (depth ${MAX_WALK_DEPTH}, ${MAX_WALK_DIRECTORIES} directories)`;
const GLOB_CHARACTER = /[*?]/;
const FILTER_FLAG = { pnpm: '--filter', npm: '--workspace', yarn: 'yarn workspace' };
/** A repository-relative directory, or undefined for one that escapes the repository or holds an expression. */
const relativeDirectory = (dir) => {
    if (dir.includes('${{') || external_node_path_namespaceObject.posix.isAbsolute(dir))
        return undefined;
    const normal = external_node_path_namespaceObject.posix.normalize(dir === '' ? '.' : dir);
    return normal === '..' || normal.startsWith('../') ? undefined : normal;
};
/** `*` matches any run of characters and `?` one; every other character matches itself. Never backtracks past one `*`. */
const wildcard = ({ pattern, text }) => {
    let p = 0;
    let t = 0;
    let star = -1;
    let mark = 0;
    while (t < text.length) {
        const next = pattern[p];
        if (next === '*') {
            star = p;
            p += 1;
            mark = t;
        }
        else if (next !== undefined && (next === '?' || next === text[t])) {
            p += 1;
            t += 1;
        }
        else if (star !== -1) {
            p = star + 1;
            mark += 1;
            t = mark;
        }
        else {
            return false;
        }
    }
    while (pattern[p] === '*')
        p += 1;
    return p === pattern.length;
};
/**
 * What a selector may be written as and still be read exactly: a plain package name or a plain relative
 * path. Anything else (a pattern, a graph or changed-file selector, an expression, braces, an
 * exclusion) names packages the check cannot list one by one.
 */
const PLAIN_NAME = /^@?[A-Za-z0-9_.+~-]+(?:\/[A-Za-z0-9_.+~-]+)?$/;
const WORKSPACE_GLOB_CHARACTERS = /^[A-Za-z0-9_.@+/*?-]+$/;
const stringList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : undefined;
/**
 * Reads `scripts` from the package.json files of a repository tree, read-only:
 * a file that is a link, too large or not valid JSON counts as absent. A script
 * that no readable file defines is reported as not defined, never as harmless.
 */
const createScriptReader = (root) => {
    const cache = new Map();
    const readPackage = (dir) => {
        if (cache.has(dir))
            return cache.get(dir);
        let found;
        try {
            const path = (0,external_node_path_namespaceObject.join)(root, dir, 'package.json');
            const read = readRegularFile({ path, maxBytes: MAX_PACKAGE_JSON_BYTES });
            if (read.kind === 'text') {
                const doc = JSON.parse(read.text);
                if (typeof doc === 'object' && doc !== null) {
                    let scripts = {};
                    if ('scripts' in doc) {
                        const raw = doc.scripts;
                        if (typeof raw === 'object' && raw !== null) {
                            scripts = {};
                            for (const [name, body] of Object.entries(raw)) {
                                if (typeof body === 'string')
                                    scripts[name] = body;
                            }
                        }
                        else {
                            scripts = undefined;
                        }
                    }
                    found = { scripts };
                    if ('name' in doc && typeof doc.name === 'string')
                        found.name = doc.name;
                    if ('workspaces' in doc) {
                        const direct = stringList(doc.workspaces);
                        const nested = typeof doc.workspaces === 'object' &&
                            doc.workspaces !== null &&
                            'packages' in doc.workspaces
                            ? stringList(doc.workspaces.packages)
                            : undefined;
                        const globs = direct ?? nested;
                        if (globs !== undefined)
                            found.workspaces = globs;
                    }
                }
            }
        }
        catch {
            found = undefined;
        }
        cache.set(dir, found);
        return found;
    };
    const readScripts = (dir) => readPackage(dir)?.scripts;
    let packageDirs;
    /** The walk below stopped at its depth or directory limit, so a package may lie beyond what it listed. */
    let walkCut = false;
    const allPackageDirs = () => {
        if (packageDirs)
            return packageDirs;
        const found = [];
        let visited = 0;
        const walk = (dir, depth) => {
            if (visited >= MAX_WALK_DIRECTORIES) {
                walkCut = true;
                return;
            }
            visited += 1;
            if (readScripts(dir) !== undefined)
                found.push(dir);
            let entries;
            try {
                entries = (0,external_node_fs_namespaceObject.readdirSync)((0,external_node_path_namespaceObject.join)(root, dir), { withFileTypes: true });
            }
            catch {
                return;
            }
            const children = entries
                .filter((entry) => entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name))
                .sort((a, b) => (a.name < b.name ? -1 : 1));
            if (depth >= MAX_WALK_DEPTH) {
                if (children.length > 0)
                    walkCut = true;
                return;
            }
            for (const entry of children)
                walk(external_node_path_namespaceObject.posix.join(dir, entry.name), depth + 1);
        };
        walk('.', 0);
        packageDirs = found;
        return found;
    };
    const subdirectories = (dir) => {
        try {
            return (0,external_node_fs_namespaceObject.readdirSync)((0,external_node_path_namespaceObject.join)(root, dir), { withFileTypes: true })
                .filter((entry) => entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name))
                .map((entry) => entry.name)
                .sort();
        }
        catch {
            return [];
        }
    };
    /** The directories under `base` that a glob (`*`, `?`, `**` segments) names; `truncated` when it grew too large to list. */
    const expandGlob = ({ base, glob }) => {
        const normal = external_node_path_namespaceObject.posix.normalize(glob.replace(/\/+$/, '') || '.');
        if (normal === '..' || normal.startsWith('../') || external_node_path_namespaceObject.posix.isAbsolute(normal))
            return { dirs: [], truncated: true };
        const segments = normal === '.' ? [] : normal.split('/');
        const found = new Set();
        let visits = 0;
        let truncated = false;
        const go = (dir, index) => {
            if (visits >= MAX_GLOB_VISITS) {
                truncated = true;
                return;
            }
            visits += 1;
            const segment = segments[index];
            if (segment === undefined) {
                found.add(dir);
                return;
            }
            if (segment === '**') {
                go(dir, index + 1);
                for (const sub of subdirectories(dir))
                    go(external_node_path_namespaceObject.posix.join(dir, sub), index);
                return;
            }
            if (!GLOB_CHARACTER.test(segment)) {
                if (subdirectories(dir).includes(segment))
                    go(external_node_path_namespaceObject.posix.join(dir, segment), index + 1);
                return;
            }
            for (const sub of subdirectories(dir))
                if (wildcard({ pattern: segment, text: sub }))
                    go(external_node_path_namespaceObject.posix.join(dir, sub), index + 1);
        };
        go(base, 0);
        return { dirs: [...found], truncated };
    };
    /** The nearest directory at or above `dir` that declares a workspace, else the repository root. */
    const workspaceRoot = (dirs) => {
        let dir = dirs.map(relativeDirectory).find((d) => d !== undefined) ?? '.';
        for (;;) {
            if (declaredPatterns(dir) !== undefined)
                return dir;
            if (dir === '.')
                return '.';
            dir = external_node_path_namespaceObject.posix.dirname(dir);
        }
    };
    const patternCache = new Map();
    /** The workspace globs a directory declares, from pnpm-workspace.yaml or a package.json `workspaces` field. */
    const declaredPatterns = (dir) => {
        if (patternCache.has(dir))
            return patternCache.get(dir);
        let patterns;
        try {
            const read = readRegularFile({
                path: (0,external_node_path_namespaceObject.join)(root, dir, 'pnpm-workspace.yaml'),
                maxBytes: MAX_WORKSPACE_YAML_BYTES
            });
            if (read.kind === 'text') {
                const doc = (0,dist/* parse */.qg)(read.text);
                // Without `packages`, pnpm takes every package.json below the file, which is the undeclared case.
                patterns =
                    typeof doc === 'object' && doc !== null && 'packages' in doc
                        ? stringList(doc.packages)
                        : undefined;
            }
        }
        catch {
            patterns = undefined;
        }
        patterns ??= readPackage(dir)?.workspaces;
        patternCache.set(dir, patterns);
        return patterns;
    };
    const workspaces = new Map();
    /** The packages of the workspace rooted at `base`, from its declared globs; every package.json below it when it declares none. */
    const workspaceOf = (base) => {
        const known = workspaces.get(base);
        if (known !== undefined)
            return known;
        const patterns = declaredPatterns(base);
        let found;
        if (patterns === undefined) {
            found = {
                packages: allPackageDirs().filter((dir) => dir === base || base === '.' || dir.startsWith(`${base}/`)),
                truncated: walkCut,
                unexpanded: false
            };
        }
        else {
            const included = new Set();
            const excluded = new Set();
            let truncated = false;
            let unexpanded = false;
            for (const raw of patterns) {
                const negated = raw.startsWith('!');
                const glob = negated ? raw.slice(1) : raw;
                if (!WORKSPACE_GLOB_CHARACTERS.test(glob))
                    unexpanded = true;
                const { dirs, truncated: cut } = expandGlob({ base, glob });
                if (cut)
                    truncated = true;
                for (const dir of dirs)
                    (negated ? excluded : included).add(dir);
            }
            found = {
                packages: [...included]
                    .filter((dir) => dir !== base && !excluded.has(dir) && readPackage(dir) !== undefined)
                    .sort(),
                truncated,
                unexpanded
            };
        }
        workspaces.set(base, found);
        return found;
    };
    const rootSettingCache = new Map();
    /**
     * True when the workspace root may be one of the packages `-r` runs in: a setting that adds it is named in
     * `.npmrc`, `pnpm-workspace.yaml` or the root package.json, or one of those files cannot be read. Settings
     * the repository does not hold (a user-level config, the job's environment) are not visible here.
     */
    const rootMayBeIncluded = (base) => {
        const known = rootSettingCache.get(base);
        if (known !== undefined)
            return known;
        let may = false;
        for (const name of ['.npmrc', 'pnpm-workspace.yaml', 'package.json']) {
            try {
                const read = readRegularFile({
                    path: (0,external_node_path_namespaceObject.join)(root, base, name),
                    maxBytes: MAX_WORKSPACE_YAML_BYTES
                });
                if (read.kind === 'text' ? INCLUDE_ROOT_SETTING.test(read.text) : read.kind !== 'missing')
                    may = true;
            }
            catch {
                may = true;
            }
        }
        rootSettingCache.set(base, may);
        return may;
    };
    /**
     * The workspace packages a `--filter`, `-r` or workspace-flag reference runs in. A selection is exact only
     * for an exact package name, or an exact path from the directory the command runs in, against a workspace
     * whose globs were all expanded; `-r` is exact only when the workspace root cannot be one of its packages.
     * Anything else (a pattern, a name that matches no package exactly, a selector the check does not model, a
     * selection that only partly matches) is reported in `inexact`, and the caller reads every package.
     */
    const selectedDirs = (ref) => {
        const base = workspaceRoot(ref.dirs);
        const workspace = workspaceOf(base);
        const candidates = [...new Set([base, ...workspace.packages])];
        const limit = workspace.truncated ? WALK_LIMIT : undefined;
        const result = (partial) => ({
            ...partial,
            candidates,
            ...(limit === undefined ? {} : { limit })
        });
        const filters = ref.filters ?? [];
        const unmodelled = ref.unmodelled ?? [];
        const first = unmodelled[0];
        if (first !== undefined)
            return result({ dirs: [], inexact: `${first} is not resolved exactly` });
        if (workspace.unexpanded)
            return result({
                dirs: [],
                inexact: `${filters[0] === undefined ? '-r' : `${FILTER_FLAG[ref.filterKind ?? 'pnpm']} ${filters[0]}`} is not resolved exactly`
            });
        if (filters.length === 0) {
            if (workspace.packages.length === 0 || ref.rootAdded === true || rootMayBeIncluded(base))
                return result({ dirs: [], inexact: '-r is not resolved exactly' });
            return result({ dirs: workspace.packages });
        }
        const kind = ref.filterKind ?? 'pnpm';
        const effective = ref.dirs.length === 0 ? ['.'] : ref.dirs.map(relativeDirectory);
        const picked = new Set();
        for (const raw of filters) {
            const dirs = exactSelector({ raw, kind, effective, candidates, base });
            if (dirs === undefined)
                return result({ dirs: [], inexact: `${FILTER_FLAG[kind]} ${raw} is not resolved exactly` });
            for (const dir of dirs)
                picked.add(dir);
        }
        return result({ dirs: [...picked] });
    };
    /** The directories one selector names exactly, or undefined when it is not a plain exact name or path. */
    const exactSelector = ({ raw, kind, effective, candidates, base }) => {
        const value = raw.trim();
        const isPath = kind === 'pnpm' && (value === '.' || /^\.\.?\//.test(value) || value === '..');
        if (isPath) {
            if (!PLAIN_PATH.test(value))
                return undefined;
            const found = [];
            for (const dir of effective) {
                if (dir === undefined)
                    return undefined;
                const target = external_node_path_namespaceObject.posix.normalize(external_node_path_namespaceObject.posix.join(dir, value.replace(/\/+$/, '') || '.'));
                if (!candidates.includes(target))
                    return undefined;
                found.push(target);
            }
            return found;
        }
        if (!PLAIN_NAME.test(value))
            return undefined;
        // An npm `-w <word>` may name a directory of workspaces as well as a package, so a word that is both is not exact.
        if (kind === 'npm' && subdirectories(base).includes(value))
            return undefined;
        const named = candidates.filter((dir) => readPackage(dir)?.name === value);
        return named.length === 0 ? undefined : named;
    };
    const lookup = (ref) => {
        const named = ref.dirs.map(relativeDirectory);
        const dirs = new Set();
        /** Why an absent script is not known to be absent: the first limit the lookup ran into. */
        let why = ref.unplaced;
        /** Set when the lookup ran into a limit of its own, apart from where the command ran (`ref.unplaced`). */
        let ownLimit = false;
        let walked = false;
        /** The selector that was not resolved exactly; every package and the root were then read. */
        let selectionWhy;
        /** A limit other than the selection: where the command ran, a directory, the package walk, a workspace listing. */
        let otherLimit = ref.unplaced !== undefined;
        const walkAll = () => {
            walked = true;
            for (const dir of allPackageDirs())
                dirs.add(dir);
        };
        if ((ref.filters?.length ?? 0) > 0 ||
            (ref.unmodelled?.length ?? 0) > 0 ||
            ref.recursive === true) {
            // `--filter` and `-r` name workspace packages, not the directory the command runs in.
            const selected = selectedDirs(ref);
            for (const dir of selected.dirs)
                dirs.add(dir);
            if (selected.limit !== undefined) {
                why ??= selected.limit;
                ownLimit = true;
                otherLimit = true;
            }
            if (selected.inexact !== undefined) {
                // A selection that is not resolved exactly reads every package and the root, so a publish behind
                // any part of it that did not resolve is not hidden, and the script is absent only if it is absent from all.
                selectionWhy = selected.inexact;
                why ??= selected.inexact;
                ownLimit = true;
                walkAll();
                for (const dir of selected.candidates)
                    dirs.add(dir);
                dirs.add('.');
            }
        }
        else {
            if (ref.dirs.length === 0)
                dirs.add('.');
            for (const dir of named)
                if (dir !== undefined)
                    dirs.add(dir);
            if (ref.wide)
                walkAll();
        }
        const direct = new Set(dirs);
        // Directories the command may have run in when a `cd` could not be followed: read, never judged absent from.
        for (const dir of ref.alsoDirs ?? []) {
            const named = relativeDirectory(dir);
            if (named !== undefined)
                dirs.add(named);
        }
        const bodies = [];
        const bodyDirs = [];
        const primary = [];
        let defined = false;
        for (const dir of dirs) {
            const scripts = readScripts(dir);
            if (scripts === undefined)
                continue;
            for (const key of [ref.name, `pre${ref.name}`, `post${ref.name}`]) {
                if (!Object.hasOwn(scripts, key))
                    continue;
                const body = scripts[key];
                if (body === undefined)
                    continue;
                bodies.push(body);
                bodyDirs.push(dir);
                primary.push(direct.has(dir));
                if (key === ref.name)
                    defined = true;
            }
        }
        for (const dir of ref.dirs) {
            if (relativeDirectory(dir) === undefined) {
                why ??= 'a directory built at run time, or outside the repository';
                ownLimit = true;
                otherLimit = true;
            }
            else if (!PLAIN_PATH.test(dir)) {
                why ??= 'a directory name the check does not read as a plain path';
                ownLimit = true;
                otherLimit = true;
            }
        }
        // A walk that stopped at its limit cannot say a script is absent from every package.
        if (walked && walkCut) {
            why ??= WALK_LIMIT;
            ownLimit = true;
            otherLimit = true;
        }
        return {
            defined,
            bodies,
            bodyDirs,
            primary,
            exact: why === undefined,
            onlyUnplaced: ref.unplaced !== undefined && !ownLimit,
            onlySelection: selectionWhy !== undefined && !otherLimit,
            ...(why === undefined ? {} : { why }),
            ...(selectionWhy === undefined ? {} : { selectionWhy })
        };
    };
    return { lookup };
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/search-patterns.ts
/**
 * The pattern argument of a search command is text to match, not a command, so a runner name in it
 * (`! grep -nE "npx |pnpm dlx" file`, `sed -n '/npx/p'`) is no use of the runner. Only the forms read
 * here are excused, and only when every flag before the pattern is one this file knows: a command it
 * cannot read with certainty is left as it is, so the runner name in it still counts.
 */
/** Whitespace-separated words of one command, with quoted strings kept whole. */
const wordsOf = (text) => {
    const words = [];
    let at = 0;
    while (at < text.length) {
        while (at < text.length && /\s/.test(text[at] ?? ''))
            at += 1;
        if (at >= text.length)
            break;
        const start = at;
        let quote = '';
        while (at < text.length && (quote !== '' || !/\s/.test(text[at] ?? ''))) {
            const char = text[at] ?? '';
            if (char === '\\' && quote !== "'")
                at += 1;
            else if (quote !== '') {
                if (char === quote)
                    quote = '';
            }
            else if (char === '"' || char === "'")
                quote = char;
            at += 1;
        }
        words.push({
            start,
            end: Math.min(at, text.length),
            text: text.slice(start, Math.min(at, text.length))
        });
    }
    return words;
};
const blank = ({ text, start, end }) => text.slice(0, start) + ' '.repeat(Math.max(0, end - start)) + text.slice(end);
const LEADING = new Set([
    '!',
    'if',
    'then',
    'else',
    'elif',
    'while',
    'until',
    'do',
    'time',
    '{',
    '('
]);
const search_patterns_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const GREP = {
    plain: 'EFGPHhIiLlnoqRrsTUVvwxzabcpuZ0123456789',
    valued: 'fmABCdD',
    longPlain: new Set([
        '--ignore-case',
        '--extended-regexp',
        '--fixed-strings',
        '--basic-regexp',
        '--perl-regexp',
        '--line-number',
        '--recursive',
        '--quiet',
        '--silent',
        '--count',
        '--files-with-matches',
        '--files-without-match',
        '--no-messages',
        '--invert-match',
        '--word-regexp',
        '--line-regexp',
        '--text',
        '--only-matching',
        '--no-filename',
        '--with-filename'
    ])
};
const RG = {
    plain: 'ncilFwxvaHhIJLloqsSuUVNpPzZb',
    valued: 'ABCgtTjmEfrdM',
    longPlain: GREP.longPlain
};
/** Blanks the pattern argument of a `grep`, `egrep`, `fgrep` or `rg` command, or returns the text unchanged when in doubt. */
const blankGrep = ({ text, args, flags }) => {
    let out = text;
    let found = false;
    for (let index = 0; index < args.length; index += 1) {
        const word = args[index];
        if (word === undefined)
            break;
        if (word.text === '--') {
            const pattern = args[index + 1];
            if (!found && pattern !== undefined)
                out = blank({ text: out, start: pattern.start, end: pattern.end });
            return out;
        }
        if (word.text.startsWith('--')) {
            if (word.text === '--regexp') {
                const pattern = args[index + 1];
                if (pattern === undefined)
                    return text;
                out = blank({ text: out, start: pattern.start, end: pattern.end });
                found = true;
                index += 1;
            }
            else if (word.text.startsWith('--regexp=')) {
                out = blank({ text: out, start: word.start + '--regexp='.length, end: word.end });
                found = true;
            }
            else if (!word.text.includes('=') && !flags.longPlain.has(word.text))
                return text;
            continue;
        }
        if (word.text.startsWith('-') && word.text.length > 1) {
            const cluster = word.text.slice(1);
            for (let at = 0; at < cluster.length; at += 1) {
                const char = cluster[at] ?? '';
                if (char === 'e') {
                    if (at + 1 < cluster.length)
                        out = blank({ text: out, start: word.start + 2 + at, end: word.end });
                    else {
                        const pattern = args[index + 1];
                        if (pattern === undefined)
                            return text;
                        out = blank({ text: out, start: pattern.start, end: pattern.end });
                        index += 1;
                    }
                    found = true;
                    break;
                }
                if (flags.valued.includes(char)) {
                    if (at + 1 >= cluster.length)
                        index += 1;
                    break;
                }
                if (!flags.plain.includes(char))
                    return text;
            }
            continue;
        }
        if (!found) {
            out = blank({ text: out, start: word.start, end: word.end });
            found = true;
        }
        return out;
    }
    return found ? out : text;
};
/** End of an `/`-style delimited part starting at `from`, skipping escaped characters; undefined when it never closes. */
const closing = ({ script, from, delimiter }) => {
    for (let at = from; at < script.length; at += 1) {
        if (script[at] === '\\')
            at += 1;
        else if (script[at] === delimiter)
            return at;
    }
    return undefined;
};
/** Blanks the match part of a sed script: `/re/` addresses and the regex of an `s` command. */
const blankSedScript = ({ text, script }) => {
    const quoted = script.text.startsWith('"') || script.text.startsWith("'");
    const base = script.start + (quoted ? 1 : 0);
    const body = script.text.slice(quoted ? 1 : 0, quoted ? -1 : undefined);
    let out = text;
    let at = 0;
    const skip = (chars) => {
        while (at < body.length && chars.includes(body[at] ?? ''))
            at += 1;
    };
    skip(' \t');
    while (body[at] === '/') {
        const end = closing({ script: body, from: at + 1, delimiter: '/' });
        if (end === undefined)
            return out;
        out = blank({ text: out, start: base + at + 1, end: base + end });
        at = end + 1;
        skip('IM');
        if (body[at] === ',')
            at += 1;
    }
    skip(' \t!');
    if (body[at] === 's' && at + 1 < body.length) {
        const delimiter = body[at + 1] ?? '/';
        const end = closing({ script: body, from: at + 2, delimiter });
        if (end !== undefined)
            out = blank({ text: out, start: base + at + 2, end: base + end });
    }
    return out;
};
const blankSed = ({ text, args }) => {
    let out = text;
    let found = false;
    for (let index = 0; index < args.length; index += 1) {
        const word = args[index];
        if (word === undefined)
            break;
        if (word.text.startsWith('--')) {
            if (!/^--(?:quiet|silent|regexp-extended|posix|debug|separate|null-data|unbuffered|in-place(?:=\S*)?|sandbox|follow-symlinks|binary|line-length=\d+)$/.test(word.text))
                return text;
            continue;
        }
        if (word.text.startsWith('-') && word.text.length > 1) {
            const cluster = word.text.slice(1);
            for (let at = 0; at < cluster.length; at += 1) {
                const char = cluster[at] ?? '';
                if (char === 'e') {
                    const script = args[index + 1];
                    if (at + 1 < cluster.length || script === undefined)
                        return text;
                    out = blankSedScript({ text: out, script });
                    found = true;
                    index += 1;
                    break;
                }
                if (char === 'f' || char === 'l') {
                    if (at + 1 >= cluster.length)
                        index += 1;
                    break;
                }
                // `-i` may carry a backup suffix glued to it; the rest of the word is that suffix.
                if (char === 'i')
                    break;
                if (!'nErszub'.includes(char))
                    return text;
            }
            continue;
        }
        if (!found)
            out = blankSedScript({ text: out, script: word });
        return out;
    }
    return out;
};
/**
 * One command's text with the pattern of a `grep`/`egrep`/`fgrep`/`rg` and the match part of a `sed`
 * script replaced by spaces; unchanged for any other command. The search tool must be the command
 * itself (after `!`, `if`, `time` and variable assignments): behind any other wrapper it is not read.
 */
const blankSearchPatterns = (command) => {
    const words = wordsOf(command);
    let index = 0;
    while (index < words.length) {
        const text = words[index]?.text ?? '';
        if (LEADING.has(text) || search_patterns_ASSIGNMENT.test(text))
            index += 1;
        else
            break;
    }
    const name = (words[index]?.text ?? '').replace(/^.*\//, '');
    const args = words.slice(index + 1);
    if (name === 'grep' || name === 'egrep' || name === 'fgrep')
        return blankGrep({ text: command, args, flags: GREP });
    if (name === 'rg')
        return blankGrep({ text: command, args, flags: RG });
    if (name === 'sed')
        return blankSed({ text: command, args });
    return command;
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/workflow-model.ts


/** Files larger than this are rejected: workflow files are small, and a huge one is not worth parsing. */
const MAX_WORKFLOW_BYTES = 1_000_000;
/** Caps alias expansion so a file of nested anchors cannot blow up memory. */
const MAX_ALIAS_COUNT = 50;
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const toText = (value) => {
    if (typeof value === 'string')
        return value;
    if (typeof value === 'number' || typeof value === 'boolean')
        return String(value);
    return '';
};
const toStringList = (value) => {
    if (typeof value === 'string')
        return [value];
    if (Array.isArray(value))
        return value.map(toText);
    return undefined;
};
const toStringMap = (value) => {
    const out = {};
    if (isRecord(value)) {
        // A list or mapping input (`run_install: [- args: ...]`) is kept as JSON text so it is not read as empty.
        for (const [key, entry] of Object.entries(value))
            out[key] =
                typeof entry === 'object' && entry !== null ? JSON.stringify(entry) : toText(entry);
    }
    return out;
};
const toTypeMap = (value) => {
    const out = {};
    if (isRecord(value)) {
        for (const [key, entry] of Object.entries(value)) {
            out[key] =
                typeof entry === 'boolean' ? 'boolean' : typeof entry === 'string' ? 'string' : 'other';
        }
    }
    return out;
};
const emptyPermissions = () => ({ present: false, scopes: {}, line: 0 });
/**
 * GitHub resolves owner and repository names case-insensitively, so identity is
 * compared on the lower-cased pair. The path inside the repository is a file
 * path and keeps its case.
 */
const parseUses = (raw) => {
    if (raw.startsWith('./')) {
        return { raw, local: true, owner: '', repo: '', path: raw, ref: '' };
    }
    const match = /^([^/@\s]+)\/([^/@\s]+)(?:\/([^@\s]*))?@(\S+)$/.exec(raw);
    if (match === null) {
        return { raw, local: false, owner: '', repo: '', path: raw, ref: '' };
    }
    return {
        raw,
        local: false,
        owner: (match[1] ?? '').toLowerCase(),
        repo: (match[2] ?? '').toLowerCase(),
        path: match[3] ?? '',
        ref: match[4] ?? ''
    };
};
const toLevel = (value) => value === 'write' || value === 'read' ? value : 'none';
const parsePermissions = ({ value, present, line }) => {
    if (!present)
        return { present: false, scopes: {}, line };
    if (value === 'read-all' || value === 'write-all')
        return { present: true, all: value, scopes: {}, line };
    const scopes = {};
    if (isRecord(value)) {
        for (const [scope, level] of Object.entries(value))
            scopes[scope] = toLevel(level);
    }
    return { present: true, scopes, line };
};
/**
 * Secret names referenced in an expression. The `secrets` context name and the
 * property syntax are case-insensitive in expressions, and both `secrets.NAME`
 * and `secrets['NAME']` read the same secret.
 */
const secretReferences = (text) => {
    const names = [];
    for (const match of text.matchAll(/\bsecrets\s*(?:\.\s*([A-Za-z0-9_-]+)|\[\s*(?:'([^']*)'|"([^"]*)")\s*\])/gi)) {
        names.push(match[1] ?? match[2] ?? match[3] ?? '');
    }
    return names;
};
/**
 * True when an expression uses the `secrets` context in a way that names no single secret:
 * `secrets[matrix.name]`, `toJSON(secrets)`, a bare `secrets`. Such a use can reach any secret, so
 * a caller that must fail closed treats it as holding one.
 */
const usesSecretsDynamically = (text) => {
    for (const expression of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
        for (const use of (expression[1] ?? '').matchAll(/\bsecrets\b(\s*(?:\.\s*[A-Za-z0-9_-]+|\[\s*(?:'[^']*'|"[^"]*")\s*\]))?/gi))
            if (use[1] === undefined)
                return true;
    }
    return false;
};
/** Environment variable names the npm client reads its registry token from. */
const NPM_TOKEN_KEYS = new Set(['NODE_AUTH_TOKEN', 'NPM_TOKEN']);
/**
 * Text that can point the npm client at another registry: an npm config variable, an `.npmrc`, a registry
 * named in any way, or a swapped user or global config file. A plain substring match, so it fails closed:
 * every spelling the check could miss (set-then-export, `$GITHUB_ENV`, a config key) still contains one of these.
 */
const NPM_REGISTRY_CLASS = /npm_config_|npmrc|registry|userconfig|globalconfig/i;
/** An `env` whose keys or values hold that text. */
const setsRegistry = (env) => isRecord(env) &&
    Object.entries(env).some(([key, value]) => NPM_REGISTRY_CLASS.test(key) || NPM_REGISTRY_CLASS.test(String(value)));
/** An `env` whose keys or values name the setting that adds the workspace root to `-r`. */
const setsRootInclusion = (env) => isRecord(env) &&
    Object.entries(env).some(([key, value]) => INCLUDE_ROOT_SETTING.test(key) || INCLUDE_ROOT_SETTING.test(String(value)));
/** Entries that reference a secret, plus every npm token variable whatever its value. */
const envSecretRefs = (env) => {
    const refs = [];
    if (isRecord(env)) {
        for (const [key, entry] of Object.entries(env)) {
            const expression = toText(entry);
            if (NPM_TOKEN_KEYS.has(key.toUpperCase()) ||
                secretReferences(expression).length > 0 ||
                usesSecretsDynamically(expression))
                refs.push({ key, expression });
        }
    }
    return refs;
};
/** Secret references in `container.env` and each `services.<id>.env`, which every step's container or sidecar reads. */
const containerEnvRefs = (job) => {
    const refs = [];
    const container = job['container'];
    if (isRecord(container))
        refs.push(...envSecretRefs(container['env']));
    const services = job['services'];
    if (isRecord(services))
        for (const service of Object.values(services))
            if (isRecord(service))
                refs.push(...envSecretRefs(service['env']));
    return refs;
};
const parseEnvironment = (value) => {
    const name = isRecord(value) ? value['name'] : value;
    const text = toText(name);
    if (text === '')
        return { kind: 'none' };
    return text.includes('${{') ? { kind: 'expression', text } : { kind: 'literal', name: text };
};
const lineOfKey = ({ doc, counter }, path) => {
    const parentPath = path.slice(0, -1);
    const last = path[path.length - 1];
    const parent = parentPath.length === 0 ? doc.contents : doc.getIn(parentPath, true);
    if ((0,dist/* isMap */.jh)(parent)) {
        for (const pair of parent.items) {
            if ((0,dist/* isScalar */.jn)(pair.key) && String(pair.key.value) === String(last) && pair.key.range) {
                return counter.linePos(pair.key.range[0]).line;
            }
        }
    }
    return 0;
};
const lineOfNode = ({ doc, counter }, path) => {
    const node = doc.getIn(path, true);
    if ((0,dist/* isNode */.Ll)(node) && node.range)
        return counter.linePos(node.range[0]).line;
    return 0;
};
const eventFromValue = ({ name, value, line }) => {
    const event = { name, line, inputs: [] };
    if (!isRecord(value))
        return event;
    const branches = toStringList(value['branches']);
    const branchesIgnore = toStringList(value['branches-ignore']);
    const tags = toStringList(value['tags']);
    const tagsIgnore = toStringList(value['tags-ignore']);
    const paths = toStringList(value['paths']);
    const types = toStringList(value['types']);
    if (branches)
        event.branches = branches;
    if (branchesIgnore)
        event.branchesIgnore = branchesIgnore;
    if (tags)
        event.tags = tags;
    if (tagsIgnore)
        event.tagsIgnore = tagsIgnore;
    if (paths)
        event.paths = paths;
    if (types)
        event.types = types;
    const inputs = value['inputs'];
    if (isRecord(inputs))
        event.inputs = Object.keys(inputs);
    return event;
};
/** `on:` may be a string, a list of names, or a map of name to filters. */
const parseEvents = ({ raw, lines }) => {
    const onLine = lineOfKey(lines, ['on']);
    if (typeof raw === 'string')
        return [{ name: raw, line: onLine, inputs: [] }];
    if (Array.isArray(raw))
        return raw.map((name) => ({ name: toText(name), line: onLine, inputs: [] }));
    if (isRecord(raw)) {
        return Object.entries(raw).map(([name, value]) => eventFromValue({ name, value, line: lineOfKey(lines, ['on', name]) }));
    }
    return [];
};
const literalWorkingDirectory = (value) => typeof value === 'string' && value.trim() !== '' && !value.includes('${{')
    ? value.trim()
    : undefined;
/** A `working-directory` that is set but holds an expression: the directory is known only at run time. */
const expressionWorkingDirectory = (value) => typeof value === 'string' && value.includes('${{');
const rawDefaultWorkingDirectory = (container) => {
    if (!isRecord(container))
        return undefined;
    const defaults = container['defaults'];
    if (!isRecord(defaults))
        return undefined;
    const run = defaults['run'];
    return isRecord(run) ? run['working-directory'] : undefined;
};
/** `defaults.run.working-directory` of a job or of the workflow. */
const defaultWorkingDirectory = (container) => literalWorkingDirectory(rawDefaultWorkingDirectory(container));
const parseSteps = ({ raw, lines, jobId }) => {
    if (!Array.isArray(raw))
        return [];
    return raw.map((entry, index) => {
        const step = isRecord(entry) ? entry : {};
        const uses = typeof step['uses'] === 'string' ? parseUses(step['uses']) : undefined;
        // A step reached through a YAML alias has no node of its own: the alias (or the `steps` key) is the nearest line.
        const model = {
            line: lineOfNode(lines, ['jobs', jobId, 'steps', index]) ||
                lineOfNode(lines, ['jobs', jobId, 'steps']) ||
                lineOfKey(lines, ['jobs', jobId, 'steps']) ||
                lineOfKey(lines, ['jobs', jobId]),
            with: toStringMap(step['with']),
            envSecretRefs: envSecretRefs(step['env']),
            registryEnv: setsRegistry(step['env']),
            rootEnv: setsRootInclusion(step['env'])
        };
        if (uses)
            model.uses = uses;
        if (typeof step['run'] === 'string')
            model.run = step['run'];
        if (typeof step['shell'] === 'string')
            model.shell = step['shell'];
        const dir = literalWorkingDirectory(step['working-directory']);
        if (dir !== undefined)
            model.workingDirectory = dir;
        if (expressionWorkingDirectory(step['working-directory']))
            model.dynamicWorkingDirectory = true;
        return model;
    });
};
const parseJobs = ({ raw, topLevel, topLevelEnv, topLevelRegistryEnv, topLevelRootEnv, topLevelDirectory, topLevelDynamic, lines }) => {
    if (!isRecord(raw))
        return [];
    return Object.entries(raw).map(([id, value]) => {
        const job = isRecord(value) ? value : {};
        const permissions = parsePermissions({
            value: job['permissions'],
            present: 'permissions' in job,
            line: lineOfKey(lines, ['jobs', id, 'permissions'])
        });
        const secrets = job['secrets'];
        const model = {
            id,
            line: lineOfKey(lines, ['jobs', id]),
            needs: toStringList(job['needs']) ?? [],
            permissions,
            effectivePermissions: permissions.present ? permissions : topLevel,
            defaultTokenPermissions: !permissions.present && !topLevel.present,
            environment: parseEnvironment(job['environment']),
            secrets: {
                inherit: secrets === 'inherit',
                names: isRecord(secrets) ? Object.keys(secrets) : [],
                values: isRecord(secrets) ? toStringMap(secrets) : {}
            },
            withKeys: isRecord(job['with']) ? Object.keys(job['with']) : [],
            withValues: toStringMap(job['with']),
            withTypes: toTypeMap(job['with']),
            // Workflow-level `env` reaches every job, so its secret references are held by each of them.
            envSecretRefs: [...topLevelEnv, ...envSecretRefs(job['env'])],
            registryEnv: topLevelRegistryEnv || setsRegistry(job['env']),
            rootEnv: topLevelRootEnv || setsRootInclusion(job['env']),
            containerEnvRefs: containerEnvRefs(job),
            steps: parseSteps({ raw: job['steps'], lines, jobId: id })
        };
        if (typeof job['uses'] === 'string')
            model.uses = parseUses(job['uses']);
        const directory = defaultWorkingDirectory(job) ?? topLevelDirectory;
        if (directory !== undefined)
            model.workingDirectory = directory;
        // The job's own default wins over the workflow's, so an expression there hides any literal one above it.
        const jobDefault = rawDefaultWorkingDirectory(job);
        if (expressionWorkingDirectory(jobDefault) || (jobDefault === undefined && topLevelDynamic))
            model.dynamicWorkingDirectory = true;
        return model;
    });
};
const failed = ({ file, text, reason, unreadable = false }) => ({
    file,
    text,
    parseError: reason,
    ...(unreadable ? { unreadable } : {}),
    events: [],
    permissions: emptyPermissions(),
    jobs: []
});
/** A directory entry that looks like a workflow file but was not read, so it cannot be checked. */
const unreadableWorkflow = ({ file, reason }) => failed({ file, text: '', reason, unreadable: true });
const parseWorkflow = ({ file, text }) => {
    if (Buffer.byteLength(text, 'utf8') > MAX_WORKFLOW_BYTES) {
        return unreadableWorkflow({
            file,
            reason: `file is larger than ${MAX_WORKFLOW_BYTES} bytes`
        });
    }
    const counter = new dist/* LineCounter */.HN();
    const doc = (0,dist/* parseDocument */.Tp)(text, { lineCounter: counter });
    const firstError = doc.errors[0];
    // The parser's own message quotes the offending source line; the code and position are enough.
    if (firstError) {
        const position = firstError.linePos?.[0];
        return failed({
            file,
            text,
            reason: `YAML ${firstError.code}${position ? ` at line ${position.line}` : ''}`
        });
    }
    let raw;
    try {
        raw = doc.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
    }
    catch (error) {
        return failed({
            file,
            text,
            reason: error instanceof Error ? error.message : 'could not read the document'
        });
    }
    if (!isRecord(raw))
        return failed({ file, text, reason: 'the document is not a mapping' });
    const lines = { doc, counter };
    const permissions = parsePermissions({
        value: raw['permissions'],
        present: 'permissions' in raw,
        line: lineOfKey(lines, ['permissions'])
    });
    return {
        file,
        text,
        events: parseEvents({ raw: raw['on'], lines }),
        permissions,
        jobs: parseJobs({
            raw: raw['jobs'],
            topLevel: permissions,
            topLevelEnv: envSecretRefs(raw['env']),
            topLevelRegistryEnv: setsRegistry(raw['env']),
            topLevelRootEnv: setsRootInclusion(raw['env']),
            ...(defaultWorkingDirectory(raw) === undefined
                ? {}
                : { topLevelDirectory: defaultWorkingDirectory(raw) }),
            topLevelDynamic: expressionWorkingDirectory(rawDefaultWorkingDirectory(raw)),
            lines
        })
    };
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/repo-scan.ts










const WORKFLOW_DIR = '.github/workflows';
const LOCAL_WORKFLOW_PREFIX = './.github/workflows/';
const LOCAL_ACTION_DIR = '.github/actions/';
/**
 * The shared release workflow checks out its own repository to this path and
 * runs actions from it. In that one file of the canonical repository the path
 * stands for the repository root, so its actions can be read from the tree.
 */
const CALLEE_CHECKOUT_PREFIX = '.pipelines/';
/** The action of the shared release workflow that publishes tarballs with the npm client; its script is not shell. */
const CALLEE_PUBLISH_ACTION = '.github/actions/npm-publish-tarballs';
/** The tools whose `publish` subcommand publishes a package. */
const PUBLISH_TOOL = /^(?:npm|pnpm|yarn|lerna|bun|changesets?|@changesets\/cli)$/;
/** Commands that only print their arguments, so a publish named in their text is not a command. */
const PRINTERS = new Set(['echo', 'printf']);
/** A word between the tool and `publish` that still means the tool publishes (it names another runner). */
const RUNNER_WORD = /^(?:exec|dlx|x|run|changesets?|lerna|npm|@changesets\/cli(?:@\S*)?)$/;
/** Anything on a line that turns printed text into something that runs, or reads it as a command. */
const RUNS_PRINTED_TEXT = /\$\(|`|(?:^|[^\w-])(?:eval|xargs)(?![\w-])/;
/**
 * True when a line sends output somewhere with a `>` (`>`, `>>`, `>(…)`, `&>`) outside quotes, but not a
 * descriptor copy such as `2>&1`. An arrow inside printed text (`echo "=> skipping"`) is not a redirect.
 * One pass over the characters, so the cost is linear in the line.
 */
const redirectsOutput = (line) => {
    let quote = '';
    for (let at = 0; at < line.length; at += 1) {
        const char = line[at];
        if (quote !== '') {
            if (char === '\\' && quote === '"')
                at += 1;
            else if (char === quote)
                quote = '';
        }
        else if (char === '\\')
            at += 1;
        else if (char === '"' || char === "'")
            quote = char;
        else if (char === '>' && line[at + 1] !== '&')
            return true;
    }
    return false;
};
const SCRIPT_RUNNERS = new Set(['pnpm', 'yarn', 'bun']);
const LEADING_PUNCTUATION = new Set(['(', '{', '$', '"', "'", '`']);
const TRAILING_PUNCTUATION = new Set([')', '}', '"', "'", '`']);
/** Trims shell openers and quotes from both ends of a word, by index so the cost is linear in its length. */
const bareWord = (token) => {
    let start = 0;
    let end = token.length;
    while (start < end && LEADING_PUNCTUATION.has(token[start] ?? ''))
        start += 1;
    while (end > start && TRAILING_PUNCTUATION.has(token[end - 1] ?? ''))
        end -= 1;
    return token.slice(start, end);
};
/** A word read as a tool name: shell quoting and any `@version` or `@tag` suffix removed. */
const toolName = (token) => stripVersion(bareWord(token));
/** The name of the command a tokenised segment runs, past variable assignments and shell keywords. */
const segmentCommand = (tokens) => {
    const skipped = new Set([
        'if',
        'then',
        'else',
        'elif',
        'do',
        'while',
        'until',
        '!',
        '{',
        '(',
        'time'
    ]);
    for (const token of tokens) {
        if (token === '' || skipped.has(token) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token))
            continue;
        return bareWord(token).replace(/^.*\//, '');
    }
    return '';
};
/**
 * Text-level publish test, the second opinion beside the command parser. Any tool word (`npm`, `pnpm`,
 * `yarn`, `lerna`, `bun`, `changeset(s)`, `@changesets/cli`) followed by flags and then `publish`, in
 * any command, quoted string or heredoc, is a publish: the text cannot say what runs the string, so it
 * fails closed. One word may sit between the tool and `publish`; it keeps the hit confirmed when it is
 * another runner or a flag's possible value, and otherwise leaves a hit for the script lookup. Only an
 * `echo` or `printf` argument that is not piped, substituted, evaluated or passed to `xargs` is text.
 * It reads each line as a list of words in one pass, so its cost is linear however the text is built.
 */
const textPublishHits = (text) => {
    const hits = { confirmed: false, printed: false, unknownWord: [] };
    for (const line of normalizeShell(text).split('\n')) {
        const lineRuns = RUNS_PRINTED_TEXT.test(line);
        const parts = line.split(/([;&|])/);
        for (let at = 0; at < parts.length; at += 2) {
            const tokens = (parts[at] ?? '').split(/\s+/);
            const printer = PRINTERS.has(segmentCommand(tokens));
            const piped = parts[at + 1] === '|';
            // The redirect must belong to this command: `&` separates `2>&1` and `&>` from the next command.
            const separator = parts[at + 1];
            const redirected = printer &&
                (redirectsOutput((parts[at] ?? '') + (separator === '&' ? '&' : '')) ||
                    (separator === '&' && (parts[at + 2] ?? '').startsWith('>')));
            for (let index = 0; index < tokens.length; index += 1) {
                const tool = toolName(tokens[index] ?? '');
                if (!PUBLISH_TOOL.test(tool))
                    continue;
                const isPublish = publishWordTest(tool);
                // Flags, the values flags take, and `$VAR` words may all sit before the word that matters; the
                // run ends at the next tool, so every token is read once.
                let next = index + 1;
                let afterFlag = false;
                while (next < tokens.length) {
                    const token = tokens[next] ?? '';
                    // `publish` is never a flag's value: a flag the check does not know cannot hide it.
                    if (isPublish(bareWord(token)))
                        break;
                    if (token.startsWith('-'))
                        afterFlag = !token.includes('=');
                    else if (token.startsWith('$') || afterFlag)
                        afterFlag = false;
                    else
                        break;
                    if (PUBLISH_TOOL.test(toolName(token)))
                        break;
                    next += 1;
                }
                const word = bareWord(tokens[next] ?? '');
                let hit;
                if (isPublish(word))
                    hit = 'sure';
                else if (word !== '' && !PUBLISH_TOOL.test(stripVersion(word))) {
                    let after = next + 1;
                    while ((tokens[after] ?? '').startsWith('-'))
                        after += 1;
                    // A runner word before the publish word (`npm run pub`) names a script, so no abbreviation here.
                    if (isPublishWord(bareWord(tokens[after] ?? '')))
                        hit = RUNNER_WORD.test(word) ? 'sure' : 'word';
                }
                if (hit === undefined)
                    continue;
                if (printer && !lineRuns && !piped && !redirected)
                    hits.printed = true;
                else if (hit === 'sure' || printer)
                    hits.confirmed = true;
                else
                    hits.unknownWord.push({ tool, word });
            }
        }
    }
    return hits;
};
/**
 * A runner word in a name-like context is not a command: `mynpx`, `npxfoo`, `npx-foo`, `@npm/x`. A
 * word right after a written-out escape (`\n`, `\t`) still counts: the text may be printed into a script.
 */
const RUNNER_BINARY_WORD = /(?:(?<![A-Za-z0-9_@-])|(?<=\\[nt]))(npx|pnpx|bunx)(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g;
const MANAGER_WORD = /(?:(?<![A-Za-z0-9_@-])|(?<=\\[nt]))(npm|pnpm|yarn|bun)(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g;
/** Process substitution (`<(…)`, `>(…)`) runs a command whose output or input is the text. */
const RUNNER_LINE_RUNS = new RegExp(`${RUNS_PRINTED_TEXT.source}|[<>]\\(`);
/** Redirect targets that carry no text anywhere a command could read it back. */
const HARMLESS_TARGET = /^\$\{?GITHUB_STEP_SUMMARY\}?$|^\/dev\/(?:null|stderr)$/;
/**
 * `line.split(/([;&|])/)` that leaves separators inside quotes alone, so `echo "a; npx b"` stays one
 * command, and leaves the `&` of a redirection (`2>&1`, `>&2`, `&>file`) with its command, so a pipe
 * after `2>&1` is still the pipe of that command. A quote that is never closed (prose such as
 * `don't`) gives the plain split instead: the test fails closed rather than hiding the rest of the line.
 */
const splitCommandParts = (line) => {
    const parts = [];
    let current = '';
    let quote = '';
    for (let at = 0; at < line.length; at += 1) {
        const char = line[at] ?? '';
        if (quote !== '') {
            if (char === '\\' && quote === '"') {
                current += char + (line[at + 1] ?? '');
                at += 1;
                continue;
            }
            if (char === quote)
                quote = '';
            current += char;
        }
        else if (char === '\\') {
            current += char + (line[at + 1] ?? '');
            at += 1;
        }
        else if (char === '"' || char === "'") {
            quote = char;
            current += char;
        }
        else if (char === '&' &&
            (line[at - 1] === '>' || line[at - 1] === '<' || line[at + 1] === '>')) {
            current += char;
        }
        else if (char === '|' && line[at + 1] === '|') {
            // `||` is the "or" list separator, not a pipe: nothing is piped into the next command.
            parts.push(current, '||');
            current = '';
            at += 1;
        }
        else if (char === ';' || char === '&' || char === '|') {
            parts.push(current, char);
            current = '';
        }
        else
            current += char;
    }
    parts.push(current);
    return quote === '' ? parts : line.split(/([;&|])/);
};
/**
 * True when the command's stdout can leave the command as something a later command reads: a redirect
 * to any file (or process substitution, `$GITHUB_OUTPUT`, `$GITHUB_ENV`) except `$GITHUB_STEP_SUMMARY`,
 * `/dev/null` and stderr (`>&2`, `1>&2`). A redirect of another descriptor (`2>file`) carries no stdout.
 * One pass over the characters, so the cost is linear in the part.
 */
const redirectsStdout = (part) => {
    let quote = '';
    for (let at = 0; at < part.length; at += 1) {
        const char = part[at] ?? '';
        if (quote !== '') {
            if (char === '\\' && quote === '"')
                at += 1;
            else if (char === quote)
                quote = '';
            continue;
        }
        if (char === '\\')
            at += 1;
        else if (char === '"' || char === "'")
            quote = char;
        else if (char === '>') {
            // Which descriptor: `&>` is both, a digit at the start of a word is that descriptor, none is stdout.
            let from = at;
            while (/[0-9]/.test(part[from - 1] ?? ''))
                from -= 1;
            const prior = part[from - 1];
            const descriptor = from < at && (prior === undefined || /\s/.test(prior)) ? part.slice(from, at) : '';
            const both = part[at - 1] === '&';
            if (descriptor !== '' && descriptor !== '1' && !both) {
                if (part[at + 1] === '>')
                    at += 1;
                continue;
            }
            let next = at + 1;
            if (part[next] === '>' || part[next] === '|')
                next += 1;
            if (part[next] === '&') {
                const copy = /^[0-9]+|^-/.exec(part.slice(next + 1))?.[0];
                if (copy === '1' || copy === '2' || copy === '-') {
                    at = next;
                    continue;
                }
                return true;
            }
            while (part[next] === ' ' || part[next] === '\t')
                next += 1;
            const target = /^[^\s;|&)]*/.exec(part.slice(next))?.[0].replace(/["']/g, '') ?? '';
            if (!HARMLESS_TARGET.test(target))
                return true;
            at = next;
        }
    }
    return false;
};
/** The Claude CLI's deny-list flag, in the two spellings it has. Any other spelling is read normally. */
const DENY_FLAG = /^--disallowed(?:Tools|-tools)(?:=|$)/;
/**
 * What a deny entry may not hold: anything the shell or the workflow expands before the CLI sees it
 * (any `$`, a backtick, process substitution), and any quote character, which can break the entry
 * apart so that a part of it is read as shell.
 */
const EXPANDS = /["'`$]|<\(|>\(/;
/** Whitespace-separated words of a text with their offsets, quoted strings kept whole. */
const positionedWords = (text) => {
    const words = [];
    let at = 0;
    while (at < text.length) {
        while (at < text.length && /\s/.test(text[at] ?? ''))
            at += 1;
        if (at >= text.length)
            break;
        const start = at;
        let quote = '';
        while (at < text.length && (quote !== '' || !/\s/.test(text[at] ?? ''))) {
            const char = text[at] ?? '';
            if (char === '\\' && quote !== "'")
                at += 1;
            else if (quote !== '') {
                if (char === quote)
                    quote = '';
            }
            else if (char === '"' || char === "'")
                quote = char;
            at += 1;
        }
        words.push({ start, end: Math.min(at, text.length) });
    }
    return words;
};
const LIST_FLAG = /^--(?:disallowed|allowed)(?:Tools|-tools)(?:=|$)/;
/** Flags that take no value, so the word after one is the next argument. */
const BOOLEAN_FLAGS = new Set(['-p', '--print', '-c', '--continue', '--verbose']);
/**
 * True when the deny-list flag at `index` is read by the Claude CLI as a flag, and not as the value of the
 * option before it (`--system-prompt --disallowedTools "Bash(npx x)"` makes the entry a prompt) or as text
 * after `--`. Fail closed: only a flag right after `claude`, after another deny or allow list, or after a
 * boolean flag (with at most the prompt word between) is known to be one.
 */
const flagIsAtArgumentPosition = ({ segment, words, index }) => {
    const at = (position) => {
        const word = words[position];
        return word === undefined ? '' : segment.slice(word.start, word.end);
    };
    const isCommand = (word) => word.replace(/^.*\//, '') === 'claude';
    const startsArguments = (word) => isCommand(word) || BOOLEAN_FLAGS.has(word);
    const checked = (position) => {
        if (position <= 0)
            return true;
        const before = at(position - 1);
        if (startsArguments(before))
            return true;
        if (LIST_FLAG.test(before) && before.endsWith('='))
            return false;
        if (/^--(?:disallowed|allowed)(?:Tools|-tools)=./.test(before))
            return checked(position - 1);
        if (before.startsWith('-'))
            return false;
        // A word that is not a flag is the value of the list flag before it, or the prompt after `claude -p`.
        const earlier = at(position - 2);
        if (/^--(?:disallowed|allowed)(?:Tools|-tools)$/.test(earlier))
            return checked(position - 2);
        return startsArguments(earlier);
    };
    return checked(index);
};
/** Ranges of the balanced `Bash(…)` entries in a deny-list argument, or undefined when any is not safe to skip. */
const denyEntries = (value) => {
    const ranges = [];
    let from = value.indexOf('Bash(');
    while (from >= 0) {
        // An entry starts at the start of the argument, after a comma or after whitespace: `mcp__x__Bash(…)` is not one.
        if (from > 0 && !/[,\s]/.test(value[from - 1] ?? '')) {
            from = value.indexOf('Bash(', from + 1);
            continue;
        }
        let depth = 0;
        let end = -1;
        for (let at = from + 4; at < value.length; at += 1) {
            if (value[at] === '(')
                depth += 1;
            else if (value[at] === ')') {
                depth -= 1;
                if (depth === 0) {
                    end = at + 1;
                    break;
                }
            }
        }
        if (end < 0 || EXPANDS.test(value.slice(from, end)))
            return undefined;
        ranges.push([from, end]);
        from = value.indexOf('Bash(', end);
    }
    return ranges;
};
/**
 * Blanks the literal, balanced `Bash(…)` entries of the argument of the Claude CLI's deny-list flag
 * (`--disallowedTools "Bash(npx *)"`): each entry only restricts what an agent may run, so a runner
 * word in it is not a use of the runner. The caller establishes that the text is arguments of the
 * Claude CLI. An unbalanced entry, or one with `$(`, a backtick or `${` in it, leaves the whole
 * argument as it is, and so does any other flag (allow lists are always read). Text outside the
 * entries stays read.
 */
const blankDeniedTools = (segment) => {
    const words = positionedWords(segment);
    let out = segment;
    for (let index = 0; index < words.length; index += 1) {
        const word = words[index];
        if (word === undefined)
            continue;
        const flag = DENY_FLAG.exec(segment.slice(word.start, word.end));
        if (flag === null || !flagIsAtArgumentPosition({ segment, words, index }))
            continue;
        let start;
        let end;
        if (flag[0].endsWith('=')) {
            start = word.start + flag[0].length;
            end = word.end;
        }
        else {
            const next = words[index + 1];
            if (next === undefined)
                continue;
            ({ start, end } = next);
        }
        const quoted = /^["']/.test(segment.slice(start, start + 1));
        const inner = quoted
            ? segment.slice(start + 1, segment[end - 1] === segment[start] ? end - 1 : end)
            : segment.slice(start, end);
        const base = start + (quoted ? 1 : 0);
        const entries = denyEntries(inner);
        if (entries === undefined)
            continue;
        for (const [from, to] of entries)
            out = out.slice(0, base + from) + ' '.repeat(to - from) + out.slice(base + to);
    }
    return out;
};
/** The words of a command part with shell syntax kept in them, split on whitespace. */
const wordsOfPart = (part) => part.split(/\s+/).filter((word) => word !== '');
/** Trims quote characters from both ends of a word, by index so the cost is linear in its length. */
const unquoted = (word) => {
    let start = 0;
    let end = word.length;
    while (start < end && repo_scan_QUOTES.has(word[start] ?? ''))
        start += 1;
    while (end > start && repo_scan_QUOTES.has(word[end - 1] ?? ''))
        end -= 1;
    return word.slice(start, end);
};
const repo_scan_QUOTES = new Set(['"', "'", '`']);
/**
 * The words that follow a package manager's name in text that may be a command line or code that builds
 * one: a `@version` glued to the name (`pnpm@9.1.0`) is skipped, and quotes, commas and brackets around
 * words are dropped, so `["npm","exec","foo"]` and `('pnpm', ['dlx', 'foo'])` read as `npm exec foo`.
 */
const wordsAfterManager = (text) => {
    const glued = text.startsWith('@') ? text.search(/[\s"',[\]()]|$/) : 0;
    return text
        .slice(glued)
        .split(/[\s,[\]]+/)
        .map(unquoted)
        .filter((word) => word !== '');
};
const OPEN_WORDS = new Set(['{', '(', 'if', 'while', 'until', 'for', 'select']);
const CLOSE_WORDS = new Set(['}', ')', 'fi', 'done']);
const NEUTRAL_WORDS = new Set(['then', 'else', 'elif', 'do', '!', 'time']);
/** Reads one command part in order, moves the nesting state past it, and says whether its command word is at the top level. */
const enterPart = ({ state, part }) => {
    const words = wordsOfPart(part);
    let index = 0;
    for (; index < words.length; index += 1) {
        let word = words[index] ?? '';
        while (word.startsWith('(')) {
            state.depth += 1;
            word = word.slice(1);
        }
        words[index] = word;
        if (word === '' || NEUTRAL_WORDS.has(word) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
            // An assignment may open a substitution on this line (`X=$(`): its characters are counted below.
            if (word !== '' && /^[A-Za-z_]/.test(word) && !NEUTRAL_WORDS.has(word))
                break;
            continue;
        }
        if (word === 'case')
            state.cases += 1;
        else if (word === 'esac')
            state.cases = Math.max(0, state.cases - 1);
        else if (OPEN_WORDS.has(word))
            state.depth += 1;
        else if (CLOSE_WORDS.has(word))
            state.depth = Math.max(0, state.depth - 1);
        else
            break;
    }
    const topLevel = state.depth === 0 && state.cases === 0 && !state.backtick;
    // Parentheses and backticks outside quotes in the rest of the part. Inside a `case` the `)` of every
    // pattern would unbalance the count, and nothing in a `case` is excused anyway.
    let quote = '';
    const rest = words.slice(index).join(' ');
    for (let at = 0; at < rest.length; at += 1) {
        const char = rest[at] ?? '';
        if (quote !== '') {
            if (char === '\\' && quote === '"')
                at += 1;
            else if (char === quote)
                quote = '';
        }
        else if (char === '\\')
            at += 1;
        else if (char === '"' || char === "'")
            quote = char;
        else if (char === '`')
            state.backtick = !state.backtick;
        else if (state.cases === 0 && char === '(')
            state.depth += 1;
        else if (state.cases === 0 && char === ')')
            state.depth = Math.max(0, state.depth - 1);
    }
    return topLevel;
};
/**
 * Runner named by a package manager's words: after the manager's name come any number of flags (with
 * or without a value) and then the subcommand. A word after a flag that has no `=` is read both ways,
 * as the flag's value and as the subcommand, so `npm --yes exec foo` and `pnpm -C dir dlx foo` both hit.
 */
const managerRunner = ({ manager, words }) => {
    let afterFlag = false;
    for (let index = 0; index < words.length; index += 1) {
        const token = words[index] ?? '';
        if (RUNNER_MANAGERS.has(runnerToolName(token)))
            return undefined;
        if (token.startsWith('-')) {
            afterFlag = !token.includes('=');
            continue;
        }
        if (token.startsWith('$')) {
            afterFlag = false;
            continue;
        }
        const sub = bareWord(token).replace(/[;,&|)]+$/, '');
        let arg;
        for (let after = index + 1; after < words.length; after += 1) {
            const candidate = words[after] ?? '';
            if (candidate.startsWith('-'))
                continue;
            arg = bareWord(candidate);
            break;
        }
        const runner = registryRunner({
            manager,
            sub,
            ...(arg === undefined ? {} : { arg })
        });
        if (runner !== undefined)
            return runner;
        if (!afterFlag)
            return undefined;
        afterFlag = false;
    }
    return undefined;
};
const RUNNER_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** A runner word read as a tool: shell quoting, a leading path and any `@version` suffix removed. */
const runnerToolName = (token) => toolName(token).replace(/^.*\//, '');
/**
 * Text-level test for a registry-fetching runner, the second opinion beside the command parser: every
 * `npx`, `pnpx` or `bunx` word, and every `npm|pnpm|yarn|bun` followed by flags (and the values flags
 * may take) and then `exec`, `dlx`, `x`, `create` or `init <package>`, anywhere in the text: a
 * command, a quoted string, a heredoc, a string inside code, an action input. A word counts at any
 * word boundary (`"cd x&&npx foo"`, `(npx foo)`, `=npx`) and not inside a longer name (`mynpx`).
 *
 * Two forms are text and not a command, and only when the command's output cannot run later: it is
 * not piped (including after `2>&1`), not in `$(…)`, backticks or process substitution, not eval'd,
 * not passed to `xargs`, and not redirected anywhere except `$GITHUB_STEP_SUMMARY` and stderr.
 * The forms are the arguments of `echo` and `printf`, and the pattern of `grep`/`egrep`/`fgrep`/`rg`
 * or the match part of a `sed` script. A redirect to `$GITHUB_OUTPUT` or `$GITHUB_ENV` is not excused,
 * because a later step can run what was written there. Each hit carries its source line. One pass over
 * each line, so the cost is linear.
 */
const textRunnerHits = (text, { claudeArgs = false } = {}) => {
    const hits = [];
    const nesting = { depth: 0, cases: 0, backtick: false };
    for (const line of normalizeShell(text).split('\n')) {
        const lineRuns = RUNNER_LINE_RUNS.test(line);
        const parts = splitCommandParts(claudeArgs ? blankDeniedTools(line) : line);
        for (let at = 0; at < parts.length; at += 2) {
            const rawPart = parts[at] ?? '';
            // Arguments of a command whose program word is `claude` (or a path ending in `/claude`).
            const part = segmentCommand(wordsOfPart(rawPart)) === 'claude' ? blankDeniedTools(rawPart) : rawPart;
            const separator = parts[at + 1];
            const topLevel = enterPart({ state: nesting, part: rawPart });
            const textOnly = topLevel && !lineRuns && separator !== '|' && !redirectsStdout(part);
            if (textOnly && PRINTERS.has(segmentCommand(wordsOfPart(part))))
                continue;
            const searched = textOnly ? blankSearchPatterns(part) : part;
            for (const match of searched.matchAll(RUNNER_BINARY_WORD))
                hits.push({ runner: match[1] ?? '', line });
            for (const match of searched.matchAll(MANAGER_WORD)) {
                const manager = match[1] ?? '';
                const runner = managerRunner({
                    manager,
                    words: wordsAfterManager(searched.slice((match.index ?? 0) + manager.length))
                });
                if (runner !== undefined)
                    hits.push({ runner, line });
            }
        }
    }
    return hits;
};
/** Arguments of a tag-only command: plain words and flags, with no quoting or shell syntax. */
const TAG_ARGUMENT = /^[\w./:@-]+$/;
const repo_scan_PACKAGE_MANAGERS = new Set(['pnpm', 'npm', 'yarn']);
const NPM_TOKEN_NAME = /npm/i;
/** True when the text-level test sees any publish, sure or not, in the text. */
const textSeesPublish = (text) => {
    const hits = textPublishHits(text);
    return hits.confirmed || hits.printed || hits.unknownWord.length > 0;
};
const runsPublishText = (text) => shell_commands_analyzeShell({ text }).publishes || textSeesPublish(text);
/**
 * Tokenised rather than one pattern with nested repetition, so the cost stays
 * linear in the length of a line whatever the workflow text holds.
 */
const isTagOnlyLine = (line) => {
    const tokens = line.split(/\s+/);
    let at = 0;
    if (repo_scan_PACKAGE_MANAGERS.has(tokens[0] ?? '')) {
        at = tokens[1] === 'exec' || tokens[1] === 'run' ? 2 : 1;
    }
    const [command, second, third] = [tokens[at], tokens[at + 1], tokens[at + 2]];
    if ((command === 'changeset' || command === 'changesets') && second === 'tag')
        at += 2;
    else if (command === 'git' && second === 'tag')
        at += 2;
    else if (command === 'git' && second === 'push' && third === '--tags')
        at += 3;
    else
        return false;
    return tokens.slice(at).every((token) => TAG_ARGUMENT.test(token));
};
/** A `publish` input whose every line only creates tags does not publish a package. */
const isTagOnly = (command) => command
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .every(isTagOnlyLine);
/** A secret whose name mentions npm, or any value under the variable names the npm client reads. */
const mentionsNpmSecret = (text) => secretReferences(text).some((name) => NPM_TOKEN_NAME.test(name));
const isNpmTokenRef = ({ key, expression }) => NPM_TOKEN_KEYS.has(key.toUpperCase()) || mentionsNpmSecret(expression);
const isSharedCallee = (uses) => {
    if (uses.local)
        return uses.path === `./${CALLEE_PATH}`;
    if (uses.repo === 'pipelines' && uses.path === CALLEE_PATH)
        return true;
    return (`${uses.owner}/${uses.repo}` === ARCHIVED_CALLEE_REPOSITORY.toLowerCase() &&
        uses.path.startsWith(`${WORKFLOW_DIR}/`) &&
        uses.path.includes('npm-release'));
};
/**
 * Reads one local composite action: only under `.github/actions/`, which the
 * checker's checkout holds, and only its own steps. Anything else (a path
 * elsewhere, a missing file, a node or docker action, a second level of local
 * action) is reported as unreadable rather than assumed harmless.
 */
const readLocalAction = ({ root, path, calleeContext }) => {
    let relative = external_node_path_namespaceObject.posix.normalize(path.replace(/^\.\//, ''));
    if (calleeContext && relative.startsWith(CALLEE_CHECKOUT_PREFIX))
        relative = relative.slice(CALLEE_CHECKOUT_PREFIX.length);
    if (!relative.startsWith(LOCAL_ACTION_DIR))
        return { ok: false, reason: 'it is outside `.github/actions/`, which the check reads' };
    const linked = linkedParent({ root, relative });
    if (linked !== undefined)
        return { ok: false, reason: `\`${linked}\` is a link, which the check does not follow` };
    for (const name of ['action.yml', 'action.yaml']) {
        const file = (0,external_node_path_namespaceObject.join)(root, relative, name);
        let text;
        try {
            const read = readRegularFile({ path: file, maxBytes: MAX_WORKFLOW_BYTES });
            if (read.kind !== 'text')
                continue;
            text = read.text;
        }
        catch {
            continue;
        }
        try {
            const doc = (0,dist/* parse */.qg)(text, { maxAliasCount: 50 });
            if (typeof doc !== 'object' || doc === null || !('runs' in doc))
                return { ok: false, reason: 'it has no `runs` block' };
            const runs = doc.runs;
            if (typeof runs !== 'object' ||
                runs === null ||
                !('using' in runs) ||
                runs.using !== 'composite' ||
                !('steps' in runs) ||
                !Array.isArray(runs.steps))
                return { ok: false, reason: 'it is not a composite action, so its code is not read' };
            const steps = runs.steps.map((step) => {
                const out = { local: false, with: {}, env: {}, actionPathVars: [] };
                if (typeof step !== 'object' || step === null)
                    return out;
                if ('run' in step && typeof step.run === 'string')
                    out.run = step.run;
                if ('shell' in step && typeof step.shell === 'string')
                    out.shell = step.shell;
                if ('working-directory' in step && typeof step['working-directory'] === 'string') {
                    const written = step['working-directory'];
                    if (written.includes('${{'))
                        out.dynamicWorkingDirectory = true;
                    else if (written.trim() !== '')
                        out.workingDirectory = written.trim();
                }
                if ('uses' in step && typeof step.uses === 'string') {
                    out.uses = step.uses;
                    out.local = step.uses.startsWith('./');
                }
                if ('env' in step && typeof step.env === 'object' && step.env !== null) {
                    for (const [key, value] of Object.entries(step.env)) {
                        out.env[key] = String(value);
                        if (/github\.action_path|GITHUB_ACTION_PATH/.test(String(value)))
                            out.actionPathVars.push(key);
                    }
                }
                if ('with' in step && typeof step.with === 'object' && step.with !== null) {
                    for (const [key, value] of Object.entries(step.with))
                        out.with[key] = String(value);
                }
                return out;
            });
            if (steps.some((step) => step.local))
                return {
                    ok: false,
                    reason: 'it uses a further local action, which the check does not follow',
                    steps,
                    text
                };
            return { ok: true, steps, text };
        }
        catch {
            return { ok: false, reason: 'it could not be parsed' };
        }
    }
    return { ok: false, reason: 'no `action.yml` was found there' };
};
/** Actions that run no repository code and are not given the token to run anything, matched exactly (owner/repo, any ref). */
const INERT_ACTIONS = new Set([
    'actions/checkout',
    'actions/setup-node',
    'pnpm/action-setup',
    'actions/upload-artifact',
    'actions/download-artifact'
]);
/** The only `registry-url` that keeps the npm self-upgrade on the registry the job already trusts. */
const NPMJS_REGISTRY_URL = /^https:\/\/registry\.npmjs\.org\/?$/;
/** `actions/setup-node` handed a `registry-url` other than npmjs.org (an expression counts as another). */
const setupNodeMovesRegistry = ({ uses, inputs }) => {
    const url = inputs['registry-url'];
    return (uses.split('@')[0]?.toLowerCase() === 'actions/setup-node' &&
        url !== undefined &&
        !NPMJS_REGISTRY_URL.test(url.trim()));
};
/** Deepest chain of local composite actions read for registry text; a deeper chain fails closed. */
const MAX_COMPOSITE_DEPTH = 8;
/** Whether a local composite action, or one it uses in turn, holds registry text (see `touchesRegistry`). */
const compositeTouchesRegistry = ({ path, env, depth }) => {
    if (depth > MAX_COMPOSITE_DEPTH)
        return true;
    const read = readLocalAction({ root: env.root, path, calleeContext: env.calleeContext });
    return (read.steps ?? []).some((step) => (step.run !== undefined && NPM_REGISTRY_CLASS.test(step.run)) ||
        Object.entries(step.env).some(([key, value]) => NPM_REGISTRY_CLASS.test(key) || NPM_REGISTRY_CLASS.test(value)) ||
        (step.uses !== undefined &&
            !step.local &&
            setupNodeMovesRegistry({ uses: step.uses, inputs: step.with })) ||
        (step.uses !== undefined &&
            step.local &&
            compositeTouchesRegistry({ path: step.uses, env, depth: depth + 1 })));
};
/** Whether one step of the job, or the local composite action it uses, holds registry text. */
const stepTouchesRegistry = ({ step, env }) => step.registryEnv ||
    (step.run !== undefined && NPM_REGISTRY_CLASS.test(step.run)) ||
    (step.uses !== undefined &&
        !step.uses.local &&
        setupNodeMovesRegistry({ uses: step.uses.raw, inputs: step.with })) ||
    (step.uses?.local === true && compositeTouchesRegistry({ path: step.uses.path, env, depth: 1 }));
/** Whether a local composite action, or one it uses in turn, names the setting that adds the workspace root to `-r`. */
const compositeNamesRootSetting = ({ path, env, depth }) => {
    if (depth > MAX_COMPOSITE_DEPTH)
        return true;
    const read = readLocalAction({ root: env.root, path, calleeContext: env.calleeContext });
    return (read.steps ?? []).some((step) => (step.run !== undefined && INCLUDE_ROOT_SETTING.test(step.run)) ||
        Object.entries(step.env).some(([key, value]) => INCLUDE_ROOT_SETTING.test(key) || INCLUDE_ROOT_SETTING.test(value)) ||
        (step.uses !== undefined &&
            step.local &&
            compositeNamesRootSetting({ path: step.uses, env, depth: depth + 1 })));
};
/** Whether one step of the job, or the local composite action it uses, names the setting that adds the workspace root to `-r`. */
const stepNamesRootSetting = ({ step, env }) => step.rootEnv ||
    (step.run !== undefined && INCLUDE_ROOT_SETTING.test(step.run)) ||
    (step.uses?.local === true && compositeNamesRootSetting({ path: step.uses.path, env, depth: 1 }));
/** True for a `with:` value that switches an install on (`run_install: true`, or a list of install settings); an expression counts as on. */
const truthyInput = (value) => value !== undefined && !['', 'false', 'null', '0', 'no'].includes(value.trim().toLowerCase());
/** `pnpm/action-setup` with `run_install` runs `pnpm install` itself, and with it every lifecycle script. */
const installsThroughAction = ({ uses, with: withInputs }) => uses !== undefined &&
    /^pnpm\/action-setup(?:\/[^@]*)?(?:@|$)/i.test(uses.trim()) &&
    truthyInput(withInputs['run_install']);
/** A `uses:` value that is code beside a publishing token: anything but an exact match on the list above. */
const usesIsCode = (raw) => {
    const match = /^([^/@\s]+\/[^/@\s]+)(?:@\S*)?$/.exec(raw.trim());
    return match === null || !INERT_ACTIONS.has((match[1] ?? '').toLowerCase());
};
/**
 * True when `pnpm/action-setup`'s `run_install` runs an install that may run repository code (lifecycle
 * scripts or `.pnpmfile.cjs`): anything truthy, unless it is a list in which every entry's `args` make a
 * confined install, judged by the same test a `run:` line gets, overrides included. An expression or
 * text that does not parse fails closed.
 */
const installRunsRepoCode = (value) => {
    if (!truthyInput(value) || value === undefined)
        return false;
    if (value.includes('${{'))
        return true;
    let parsed;
    try {
        parsed = (0,dist/* parse */.qg)(value);
    }
    catch {
        return true;
    }
    if (!Array.isArray(parsed) || parsed.length === 0)
        return true;
    return !parsed.every((entry) => {
        const args = entry?.args;
        const list = Array.isArray(args) ? args : typeof args === 'string' ? args.split(/\s+/) : [];
        return pnpmInstallIsConfined(list.map(String));
    });
};
/**
 * The only `version:` inputs of `changesets/action` that pass: each is what the action runs when the input
 * is left out, so naming it adds nothing. Matched as text, never run; any other value (a repository script,
 * chained commands) is code.
 */
const PLAIN_CHANGESETS_VERSION = /^(?:(?:pnpm(?: exec)?|npx) )?changeset version$/;
/** Whether a `changesets/action` `version:` input is something other than the plain default command. */
const versionInputIsCode = (text) => text !== undefined &&
    text.trim() !== '' &&
    !PLAIN_CHANGESETS_VERSION.test(text.replace(/[ \t]+/g, ' ').trim());
/**
 * Whether an action step is code beside a publishing token. `pnpm/action-setup` is code when its install
 * may run scripts; `changesets/action` with a publish input is the recognised publish step, so it is not
 * code by itself, but the command in the publish input is classified like a `run:` line (`commandsRunCode`)
 * and the version input must be the plain default; any other use of it is code.
 */
const actionStepIsCode = ({ raw, withInputs, commandsRunCode }) => {
    if (installsThroughAction({ uses: raw, with: withInputs }))
        return installRunsRepoCode(withInputs['run_install']);
    if (isChangesetsAction(raw) && changesetsPublishesPackages(withInputs)) {
        return (CHANGESETS_PUBLISH_INPUTS.some((key) => {
            const publish = withInputs[key];
            return publish !== undefined && publish.trim() !== '' && commandsRunCode(publish);
        }) || CHANGESETS_VERSION_INPUTS.some((key) => versionInputIsCode(withInputs[key])));
    }
    return usesIsCode(raw);
};
const isChangesetsAction = (uses) => uses !== undefined && /^changesets\/action@/i.test(uses);
/**
 * The two majors of `changesets/action` name the same inputs differently: v1 reads `publish` and `version`,
 * v2 reads `publish-script` and `version-script`. Each pair is read as one input, so a workflow is judged the
 * same whichever major it pins, and one that sets both names is judged on both.
 */
const CHANGESETS_PUBLISH_INPUTS = ['publish', 'publish-script'];
const CHANGESETS_VERSION_INPUTS = ['version', 'version-script'];
const changesetsPublishesPackages = (withInputs) => CHANGESETS_PUBLISH_INPUTS.some((key) => {
    const command = withInputs[key] ?? '';
    return command.trim() !== '' && !isTagOnly(command);
});
/** A write to a file every later step reads: `$GITHUB_ENV` and `$GITHUB_OUTPUT`. */
const STEP_STATE_WRITE = /\bGITHUB_(?:ENV|OUTPUT)\b/;
/** Only `bash` and `sh` are read as shell; any other `shell:` (python, pwsh, a custom template) runs text the check cannot parse. */
const READABLE_SHELL = /^(?:bash|sh)(?:\s|$)/;
/**
 * How a step that holds the npm token lets code reach it, or undefined when it does not. Confinement is
 * an allowlist: the step must run only installs that run no lifecycle script (and, for pnpm, no
 * `.pnpmfile.cjs`) and a few inert commands, and must write the token to no file, to `$GITHUB_ENV` or to
 * `$GITHUB_OUTPUT`. Any redirection to a file counts, including to a temporary file: it fails closed.
 */
const stepTokenReach = ({ text, baseDirs, shell }) => {
    if (shell !== undefined && !READABLE_SHELL.test(shell.trim()))
        return `runs under \`shell: ${shell}\`, which the check cannot read, so it may hand it to any code`;
    const clean = normalizeShell(text);
    if (STEP_STATE_WRITE.test(clean))
        return 'writes to `$GITHUB_ENV` or `$GITHUB_OUTPUT`, which later steps read';
    const facts = shell_commands_analyzeShell({ text, baseDirs });
    if (facts.runsOther)
        return 'hands it to a command that is not an install run with `--ignore-scripts` (and `--ignore-pnpmfile` for pnpm) or a known-inert command';
    if (facts.fileWrites.length > 0) {
        // A file the step creates with `mktemp` (or under `$RUNNER_TEMP`) and removes in the same text is private to it.
        const temp = [
            ...clean.matchAll(/\b([A-Za-z_]\w*)=["']?(?:\$\(\s*mktemp\b|\$\{?RUNNER_TEMP\b)/g)
        ].map((m) => m[1] ?? '');
        const target = (name) => new RegExp(`^\\$(?:${name}\\b|\\{${name}\\})$`);
        const removed = (name) => new RegExp(`\\brm\\s+(?:-\\S+\\s+)*["']?\\$\\{?${name}\\b`).test(clean);
        const stray = facts.fileWrites.filter((file) => !temp.some((name) => target(name).test(file) && removed(name)));
        if (stray.length > 0)
            return 'redirects output to a file other than a temporary one it removes, where later steps can read the token';
    }
    return undefined;
};
const referencesInput = ({ step, name }) => {
    const escaped = name.replace(/[^A-Za-z0-9_-]/g, '');
    const pattern = new RegExp(`\\binputs\\s*(?:\\.\\s*${escaped}\\b|\\[\\s*['"]${escaped}['"]\\s*\\])|toJSON\\s*\\(\\s*inputs\\s*\\)`);
    return [step.run ?? '', ...Object.values(step.env), ...Object.values(step.with)].some((text) => pattern.test(text));
};
const CALLABLE_WITHOUT_CALLER = "a callable workflow with no same-repository caller runs in its caller's checkout";
const EXPRESSION_DIRECTORY = 'the working directory is built from an expression';
const CHECKOUT_THIS_REPOSITORY = /^\$\{\{\s*github\.repository\s*\}\}$/;
const checkoutsOf = ({ job, repository }) => job.steps
    .filter((step) => step.uses !== undefined &&
    !step.uses.local &&
    step.uses.owner === 'actions' &&
    step.uses.repo === 'checkout')
    .map((step) => {
    const rawPath = (step.with['path'] ?? '').trim();
    const target = (step.with['repository'] ?? '').trim();
    let path;
    if (rawPath === '')
        path = '';
    else if (!/[$`]/.test(rawPath) && !external_node_path_namespaceObject.posix.isAbsolute(rawPath)) {
        const normal = external_node_path_namespaceObject.posix.normalize(rawPath).replace(/\/+$/, '');
        if (normal !== '..' && !normal.startsWith('../'))
            path = normal === '.' ? '' : normal;
    }
    return {
        path,
        own: target === '' ||
            CHECKOUT_THIS_REPOSITORY.test(target) ||
            (repository !== '' && sameRepository({ a: target, b: repository }))
    };
});
/**
 * Where the job put checkouts of other repositories, relative to this repository's root, so a `cd` or a
 * directory flag that lands under one is known to leave this repository's package.json files behind.
 */
const foreignDirsOf = (checkouts) => {
    const roots = new Set(checkouts.filter((checkout) => checkout.own).map((c) => c.path));
    const [root = ''] = roots.size === 1 ? roots : [];
    return checkouts.flatMap(({ own, path }) => {
        if (own || path === undefined || path === '')
            return [];
        if (root === '')
            return [path];
        return path.startsWith(`${root}/`) ? [path.slice(root.length + 1)] : [];
    });
};
const underPath = ({ dir, path }) => dir !== undefined && path !== '' && (dir === path || dir.startsWith(`${path}/`));
/**
 * The directories a step runs in, relative to this repository's root, and why they are not known exactly.
 * A checkout written to a `path` moves the repository below the workspace: a step is resolved against that
 * path when the checkout is of this repository, and left unresolved when it is of another repository
 * (whose package.json files are not in this tree) or when the path or the repository cannot be read.
 */
const placeStep = ({ job, step, checkouts, composite = false }) => {
    const written = step.workingDirectory ?? (composite ? undefined : job.workingDirectory);
    const dir = written === undefined ? undefined : external_node_path_namespaceObject.posix.normalize(written);
    const baseDirs = written === undefined ? [] : [written];
    if (step.dynamicWorkingDirectory === true ||
        (!composite && step.workingDirectory === undefined && job.dynamicWorkingDirectory === true))
        return { baseDirs, why: EXPRESSION_DIRECTORY, workspaceIsRoot: checkouts.length === 0 };
    if (checkouts.length === 0)
        return { baseDirs, workspaceIsRoot: true };
    if (checkouts.some((checkout) => checkout.path === undefined))
        return { baseDirs, why: 'a checkout path the check cannot read', workspaceIsRoot: false };
    const roots = new Set(checkouts.filter((checkout) => checkout.own).map((c) => c.path));
    if (roots.size !== 1)
        return {
            baseDirs,
            why: roots.size === 0
                ? 'the job checks out another repository, whose package.json files are not in this tree'
                : 'the job checks this repository out to more than one path',
            workspaceIsRoot: false
        };
    const [root = ''] = roots;
    if (checkouts.some((checkout) => !checkout.own && underPath({ dir, path: checkout.path ?? '' })))
        return {
            baseDirs,
            why: 'the step runs in a checkout of another repository',
            workspaceIsRoot: root === ''
        };
    if (root === '')
        return { baseDirs, workspaceIsRoot: true };
    if (underPath({ dir, path: root }))
        return {
            baseDirs: [dir === root ? '.' : (dir ?? '').slice(root.length + 1)],
            workspaceIsRoot: false
        };
    return {
        baseDirs,
        why: `this repository is checked out to ${root}, which the step's directory is not under`,
        workspaceIsRoot: false
    };
};
/** How many scripts deep a wrapper chain is read; a longer chain is treated as other code. */
const MAX_SCRIPT_DEPTH = 8;
const scriptKey = (ref) => `${ref.name}|${ref.dirs.join(',')}|${ref.wide}|${(ref.filters ?? []).join(',')}|${ref.filterKind ?? ''}|${(ref.unmodelled ?? []).join(',')}|${ref.recursive === true}|${ref.ifPresent === true}|${(ref.alsoDirs ?? []).join(',')}`;
/**
 * A script called from the body of another script runs in that script's package: it inherits the
 * directories and the workspace-wide lookup the outer script was found through. When the outer script
 * was found by `--filter` or `-r`, its body ran in one known package (`bodyDir`), so the inner script is
 * read there and the selection is not carried on to every package.
 */
const nestedRef = ({ inner, outer, bodyDir }) => bodyDir !== undefined &&
    ((outer.filters?.length ?? 0) > 0 ||
        (outer.unmodelled?.length ?? 0) > 0 ||
        outer.recursive === true)
    ? {
        ...inner,
        dirs: [...new Set([...inner.dirs, bodyDir])],
        ...(outer.unplaced === undefined ? {} : { unplaced: outer.unplaced })
    }
    : {
        ...inner,
        dirs: [
            ...new Set([
                ...inner.dirs,
                ...outer.dirs,
                // A script found in one of several candidate directories runs its inner scripts there.
                ...(outer.alsoDirs === undefined || bodyDir === undefined ? [] : [bodyDir])
            ])
        ],
        wide: inner.wide || outer.wide,
        // An outer script run where the check could not tell leaves its inner scripts just as unplaced.
        ...(outer.unplaced === undefined ? {} : { unplaced: outer.unplaced }),
        // The outer script was read in more than one directory the check could not choose between.
        ...(outer.alsoDirs === undefined
            ? {}
            : { alsoDirs: [...new Set([...(inner.alsoDirs ?? []), ...outer.alsoDirs])] })
    };
const scanJob = ({ job, env }) => {
    /**
     * Something in the job (any `env` in scope, any run line, a local composite action) names the setting that
     * adds the workspace root to `-r`: no `-r` of the job is then known to leave the root out.
     */
    const rootMayBeAdded = job.rootEnv || job.steps.some((step) => stepNamesRootSetting({ step, env }));
    const findScript = (ref) => env.reader.lookup(rootMayBeAdded ? { ...ref, rootAdded: true } : ref);
    const runs = [];
    /** A publish that is not only a dry run; text that names a publish with no dry-run flag counts as live. */
    let livePublish = false;
    /** Text that only names a publish (printed, or a word that may be a script): a person confirms it. */
    let printedPublish = false;
    let wordPublish = false;
    let tooDeep = false;
    let runsCode = false;
    let runsOtherCode = false;
    let idToken = false;
    let npmToken = false;
    const unreadable = [];
    const reach = [];
    const unresolved = new Set();
    /** Top-level scripts left unjudged because where they run, or which packages they reach, is not known here. */
    const unplaced = [];
    /** A top-level script that no package.json defines, run where the check knows it runs. */
    let topLevelMissing = false;
    const eff = job.effectivePermissions;
    if (eff.all === 'write-all' || eff.scopes['id-token'] === 'write')
        idToken = true;
    if (job.envSecretRefs.some(isNpmTokenRef))
        npmToken = true;
    if (Object.entries(job.withValues).some(([key, expression]) => isNpmTokenRef({ key, expression })))
        npmToken = true;
    if (job.envSecretRefs.some(isNpmTokenRef))
        reach.push({
            line: job.line,
            what: 'it is set in the job or workflow `env`, so every step reads it'
        });
    if (Object.entries(job.secrets.values).some(([key, expression]) => isNpmTokenRef({ key, expression }))) {
        npmToken = true;
        reach.push({
            line: job.line,
            what: 'it is passed to a reusable workflow, whose steps the check does not read'
        });
    }
    if (job.containerEnvRefs.some(isNpmTokenRef)) {
        npmToken = true;
        reach.push({
            line: job.line,
            what: 'it is set in `container.env` or `services.*.env`, so everything in that container reads it'
        });
    }
    /**
     * The text-level test over any string a job hands to something that may run it. A word between
     * `pnpm`/`yarn`/`bun` and `publish` that names a package script is decided by that script's body,
     * one level down; any other word leaves a possible publish.
     */
    const noteText = ({ text, baseDirs, lookup, dry = false }) => {
        const hits = textPublishHits(text);
        if (hits.confirmed) {
            if (!dry)
                livePublish = true;
        }
        if (hits.printed)
            printedPublish = true;
        for (const { tool, word } of hits.unknownWord) {
            const found = lookup && SCRIPT_RUNNERS.has(tool)
                ? findScript({ name: word, dirs: baseDirs, wide: true })
                : undefined;
            if (found === undefined || !found.defined) {
                wordPublish = true;
                continue;
            }
            for (const body of found.bodies) {
                const inner = shell_commands_analyzeShell({ text: body });
                if (inner.livePublishes)
                    livePublish = true;
                noteText({
                    text: body,
                    baseDirs: [],
                    lookup: false,
                    dry: inner.publishes && !inner.livePublishes
                });
            }
        }
    };
    // A script is "the publish" only when every body of that name is nothing but a publish (plus inert
    // commands) or a call to scripts that are themselves only the publish; any other command in the body is
    // other code and fails closed.
    const publishingScript = (ref) => scriptIsPublish({ ref, depth: 0, stack: [] });
    /**
     * The verdict for a script at a depth, remembered so a workspace-wide run over many packages reads each
     * script once per depth, not once per path to it. A script in a cycle is not only the publish on any path,
     * so the remembered verdict does not depend on the stack it was first reached through.
     */
    const publishVerdicts = new Map();
    const scriptIsPublish = ({ ref, depth, stack }) => {
        const key = scriptKey(ref);
        // A cycle, or a chain deeper than the check reads, is not known to be only the publish.
        if (depth > MAX_SCRIPT_DEPTH || stack.includes(key))
            return false;
        const memo = `${key}@${depth}`;
        const known = publishVerdicts.get(memo);
        if (known !== undefined)
            return known;
        const verdict = readScriptIsPublish({ ref, depth, stack, key });
        publishVerdicts.set(memo, verdict);
        return verdict;
    };
    const readScriptIsPublish = ({ ref, depth, stack, key }) => {
        const { bodies, bodyDirs, primary } = findScript(ref);
        const nestedStack = [...stack, key];
        // Only a job holding `id-token: write` reads past the first script; a token job keeps its one-level reading.
        const nested = ({ inner, bodyDir }) => idToken &&
            scriptIsPublish({
                ref: nestedRef({ inner, outer: ref, bodyDir }),
                depth: depth + 1,
                stack: nestedStack
            });
        const verdicts = new Map();
        const bodyIsPublish = (index) => {
            const known = verdicts.get(index);
            if (known !== undefined)
                return known;
            const verdict = readBody(index);
            verdicts.set(index, verdict);
            return verdict;
        };
        const readBody = (index) => {
            const inner = shell_commands_analyzeShell({
                text: bodies[index] ?? '',
                // A script runs in the directory of the package that defines it, so its `cd` starts there.
                baseDirs: bodyDirs[index] === undefined ? [] : [bodyDirs[index]],
                publishingScript: (next) => nested({ inner: next, bodyDir: bodyDirs[index] })
            });
            // A registry runner in a script reached through another script is code in an OIDC job, whatever it
            // runs: the publish a wrapper reaches must not be one that fetches its tool at run time.
            if (depth > 0 && idToken && inner.runnerSites.length > 0) {
                runsCode = true;
                return false;
            }
            // The exact self-upgrade in a script body is code once the job holds registry text, as in a `run:` line.
            for (const upgrade of inner.npmUpgrades)
                if (!upgrade.allowed || touchesRegistry)
                    blockedUpgrades.push(upgrade.command);
            if (inner.npmSelfUpgrade === true && touchesRegistry) {
                runsCode = true;
                return false;
            }
            // In an OIDC job a confined install beside the publish is code, as on a `run:` line (the token rule
            // allows it on purpose), so the body is judged by the job's own standard.
            const publishes = inner.publishes ||
                (inner.scripts.length > 0 &&
                    inner.scripts.every((next) => nested({ inner: next, bodyDir: bodyDirs[index] })));
            return publishes && !inner.runsOtherCode && !(idToken && inner.runsCode);
        };
        // When a `cd` could not be followed, the script is also read in the directories a plain `cd` reading
        // would have used (the primary ones): a publish there is a publish even if another candidate directory
        // holds a script of the same name that does something else.
        const indices = bodies.map((_, index) => index);
        const isPublish = (bodies.length > 0 && indices.every(bodyIsPublish)) ||
            (ref.alsoDirs !== undefined &&
                indices.some((index) => primary[index] === true) &&
                indices.filter((index) => primary[index] === true).every(bodyIsPublish));
        // `id-token: write` is a publish credential like a token, so a script that is more than the publish
        // (or cannot be read) is code in that job, as the same text on a `run:` line would be. The token rules
        // already read `runsOtherCode`, so only the OIDC credential needs the flag.
        if (!isPublish && idToken)
            runsCode = true;
        return isPublish;
    };
    /**
     * Whether a command an action is given (a `changesets/action` publish or version input, in the job or in a
     * local composite action) runs other code, judged as a `run:` line is: the exact npm self-upgrade is code
     * once the job holds registry text, and is then named in the finding like a `run:` line's.
     */
    const commandsRunCode = (text) => {
        const facts = shell_commands_analyzeShell({ text, publishingScript });
        for (const upgrade of facts.npmUpgrades)
            if (!upgrade.allowed || touchesRegistry)
                blockedUpgrades.push(upgrade.command);
        // As in `readShell`, the blocked self-upgrade is also what the `id-token: write` rule reads.
        if (facts.npmSelfUpgrade === true && touchesRegistry)
            runsCode = true;
        return facts.runsOtherCode;
    };
    /**
     * Whether any text of the job (step scripts, comments included; `env` keys and values at step, job and
     * workflow level; the same of every local composite action it uses; `actions/setup-node` with a
     * `registry-url` other than npmjs.org) names the registry, an `.npmrc` or an npm config variable. The check
     * cannot follow every way such text can send an npm self-upgrade to another registry, so any mention counts.
     */
    const touchesRegistry = job.registryEnv || job.steps.some((step) => stepTouchesRegistry({ step, env }));
    /** Self-upgrade commands the check does not clear, named in the finding. */
    const blockedUpgrades = [];
    const readShell = ({ text, baseDirs, actionPathVars, unplacedWhy, workspaceIsRoot, foreignDirs }) => {
        runs.push(normalizeShell(text));
        const facts = shell_commands_analyzeShell({
            text,
            baseDirs,
            workspaceIsRoot,
            foreignDirs,
            ...(actionPathVars === undefined ? {} : { actionPathVars }),
            ...(unplacedWhy === undefined ? {} : { unplacedWhy }),
            publishingScript
        });
        if (facts.livePublishes)
            livePublish = true;
        noteText({ text, baseDirs, lookup: true, dry: facts.publishes && !facts.livePublishes });
        if (facts.tooDeep)
            tooDeep = true;
        if (facts.runsCode)
            runsCode = true;
        if (facts.runsOtherCode)
            runsOtherCode = true;
        // The exact self-upgrade is cleared only while nothing in the job can point npm at another registry.
        if (facts.npmSelfUpgrade && touchesRegistry) {
            runsCode = true;
            runsOtherCode = true;
        }
        for (const upgrade of facts.npmUpgrades)
            if (!upgrade.allowed || touchesRegistry)
                blockedUpgrades.push(upgrade.command);
        for (const ref of facts.scripts)
            followScript({ ref, depth: 0, stack: [] });
    };
    /** The shallowest depth each script was already read at, by script key. */
    const followedAt = new Map();
    /**
     * Reads a script's bodies for a publish and follows the scripts they call through the same reader, so a
     * wrapper (`"release": "npm run inner"`) is judged by what its inner script does. Only a job holding
     * `id-token: write` reads past the first script; a token job keeps its one-level reading. A script a body
     * calls that no package.json defines is a possible publish there (fail closed); a cycle or a chain deeper
     * than `MAX_SCRIPT_DEPTH` counts as a command nested too deeply.
     */
    const followScript = ({ ref, depth, stack, outer }) => {
        if (depth > 0 && !idToken)
            return;
        const key = scriptKey(ref);
        const found = findScript(ref);
        // `--if-present` on a script an outer script calls: an absent script runs nothing, but only when the
        // lookup that found it absent is exact. Where it could not look everywhere, the call may still reach a
        // script that publishes, so it is read as an unknown word, as it was before `--if-present` was honoured.
        // The one exception is a `cd` the check cannot follow (`cd -`, `cd "$DIR"`) as the only limit: the
        // script is then absent from every directory the command could have run in that the check read, so the
        // call is named in a notice with that reason instead (the same call at a followed directory is one too).
        const unfollowedCdOnly = outer !== undefined &&
            idToken &&
            !found.defined &&
            found.onlyUnplaced &&
            ref.unplaced === CD_UNKNOWN;
        if (unfollowedCdOnly) {
            unresolved.add(ref.name);
            if (!unplaced.some((item) => item.name === ref.name && item.reason === CD_UNKNOWN))
                unplaced.push({ name: ref.name, reason: CD_UNKNOWN });
        }
        // `--if-present` makes an absent script optional only on an exact lookup: where the lookup could not look
        // everywhere, the call may still reach a script that publishes, so it is judged as if it were not given.
        const optional = ref.optional === true || (ref.ifPresent === true && found.exact);
        // A selection that was not resolved exactly read every package and the root; a script it found that
        // publishes nothing is still named, so the selection is never a silent pass.
        if (found.defined && found.selectionWhy !== undefined && idToken) {
            if (!unplaced.some((item) => item.name === ref.name && item.reason === found.selectionWhy))
                unplaced.push({ name: ref.name, reason: found.selectionWhy });
        }
        if (!found.defined && !optional) {
            unresolved.add(ref.name);
            if (outer !== undefined && idToken && !unfollowedCdOnly)
                wordPublish = true;
            // A top-level script that an explicit run form names and no package.json defines may be a publish
            // the check cannot read, but only when the lookup is exact: where it runs and which packages it reaches
            // are known, and the package.json files are this repository's own. A selection that was not resolved
            // exactly read every package and the root, so when that is the only limit and the script is in none
            // of them, it is absent wherever it could have run. Any other limit of the check's own (an
            // expression, a `cd` it cannot follow, a checkout path, the package walk, a callable workflow with no
            // caller here) is named in a notice instead. A bare `pnpm <word>` may be a package binary, so it is
            // never judged absent.
            if (outer === undefined && idToken) {
                const own = found.onlySelection ? undefined : found.why;
                const why = own ?? (env.reusable ? CALLABLE_WITHOUT_CALLER : undefined);
                if (why === undefined && found.onlySelection && ref.bare === true) {
                    // A bare word may be a package binary, so it is never judged absent; the selection is still named.
                    if (!unplaced.some((item) => item.name === ref.name && item.reason === found.selectionWhy))
                        unplaced.push({ name: ref.name, reason: found.selectionWhy ?? '' });
                }
                else if (why !== undefined) {
                    if (!unplaced.some((item) => item.name === ref.name && item.reason === why))
                        unplaced.push({ name: ref.name, reason: why });
                }
                else if (ref.bare !== true)
                    topLevelMissing = true;
            }
        }
        if (depth >= MAX_SCRIPT_DEPTH || stack.includes(key)) {
            if (found.bodies.length > 0) {
                tooDeep = true;
                if (idToken)
                    wordPublish = true;
            }
            return;
        }
        // Every effect below is a flag that only ever turns on, so a script already read at this depth or
        // shallower adds nothing: this bounds a workspace-wide run to one reading per script and depth.
        const seenAt = followedAt.get(key);
        if (seenAt !== undefined && seenAt <= depth)
            return;
        followedAt.set(key, depth);
        for (const [index, body] of found.bodies.entries()) {
            // A script runs in the directory of the package that defines it, so its `cd` starts there.
            const bodyDir = found.bodyDirs[index];
            const inner = shell_commands_analyzeShell({ text: body, baseDirs: bodyDir === undefined ? [] : [bodyDir] });
            if (inner.livePublishes)
                livePublish = true;
            noteText({
                text: body,
                baseDirs: [],
                lookup: false,
                dry: inner.publishes && !inner.livePublishes
            });
            if (inner.tooDeep)
                tooDeep = true;
            for (const next of inner.scripts)
                followScript({
                    ref: nestedRef({ inner: next, outer: ref, bodyDir }),
                    depth: depth + 1,
                    stack: [...stack, key],
                    outer: ref
                });
        }
    };
    const readInput = (value, baseDirs) => {
        const facts = shell_commands_analyzeShell({ text: value, baseDirs });
        if (facts.livePublishes)
            livePublish = true;
        noteText({ text: value, baseDirs, lookup: true, dry: facts.publishes && !facts.livePublishes });
    };
    const checkouts = checkoutsOf({ job, repository: env.repository });
    const foreignDirs = foreignDirsOf(checkouts);
    for (const step of job.steps) {
        const { baseDirs, why: unplacedWhy, workspaceIsRoot } = placeStep({ job, step, checkouts });
        if (step.run !== undefined) {
            readShell({
                text: step.run,
                baseDirs,
                workspaceIsRoot,
                foreignDirs,
                ...(unplacedWhy === undefined ? {} : { unplacedWhy })
            });
            // A token written straight into a command (for example an `.npmrc` line) is still a credential.
            if (mentionsNpmSecret(step.run))
                npmToken = true;
            if (step.envSecretRefs.some(isNpmTokenRef) ||
                Object.entries(step.with).some(([key, expression]) => isNpmTokenRef({ key, expression })) ||
                mentionsNpmSecret(step.run)) {
                const what = stepTokenReach({
                    text: step.run,
                    baseDirs,
                    ...(step.shell === undefined ? {} : { shell: step.shell })
                });
                if (what !== undefined)
                    reach.push({ line: step.line, what: `step at line ${step.line} ${what}` });
            }
        }
        // An action step that is not a readable local action runs code the check cannot see (and
        // `actions/setup-node` exports its `NODE_AUTH_TOKEN` to every later step), so a token it receives is a reach.
        if (step.uses !== undefined &&
            !step.uses.local &&
            (step.envSecretRefs.some(isNpmTokenRef) ||
                Object.entries(step.with).some(([key, expression]) => isNpmTokenRef({ key, expression }))))
            reach.push({
                line: step.line,
                what: `step at line ${step.line} hands it to the action \`${step.uses.raw}\`, whose code the check does not read`
            });
        if (step.uses !== undefined &&
            !step.uses.local &&
            actionStepIsCode({ raw: step.uses.raw, withInputs: step.with, commandsRunCode }))
            runsOtherCode = true;
        // `pnpm/action-setup` installing through `run_install` is a dependency install like a `run:` line's. Beside
        // a publish any install is code, whatever its flags; the flags only matter to a job that does not publish.
        if (step.uses !== undefined &&
            !step.uses.local &&
            installsThroughAction({ uses: step.uses.raw, with: step.with }))
            runsCode = true;
        if (step.envSecretRefs.some(isNpmTokenRef))
            npmToken = true;
        if (Object.entries(step.with).some(([key, expression]) => isNpmTokenRef({ key, expression })))
            npmToken = true;
        if (isChangesetsAction(step.uses?.raw) && changesetsPublishesPackages(step.with)) {
            livePublish = true;
        }
        // A string handed to an action as an input can be a command the action runs (a retry wrapper's `command`).
        if (step.uses !== undefined)
            for (const value of Object.values(step.with))
                readInput(value, baseDirs);
        if (step.uses?.local) {
            const read = readLocalAction({
                root: env.root,
                path: step.uses.path,
                calleeContext: env.calleeContext
            });
            if (!read.ok) {
                unreadable.push({ path: step.uses.raw, reason: read.reason });
                continue;
            }
            if (env.calleeContext &&
                external_node_path_namespaceObject.posix.normalize(step.uses.path.replace(/^\.\//, '')) ===
                    `${CALLEE_CHECKOUT_PREFIX}${CALLEE_PUBLISH_ACTION}`) {
                livePublish = true;
            }
            // Only an action that does not come from the repository under review has its own
            // directory outside what the change can alter; in a reviewed repository the
            // action's directory is repository code like any other.
            const external = env.calleeContext &&
                external_node_path_namespaceObject.posix.normalize(step.uses.path.replace(/^\.\//, '')).startsWith(CALLEE_CHECKOUT_PREFIX);
            const outerEnvToken = step.envSecretRefs.some(isNpmTokenRef);
            const tokenInputs = Object.entries(step.with)
                .filter(([key, expression]) => isNpmTokenRef({ key, expression }))
                .map(([key]) => key);
            for (const inner of read.steps) {
                // The token reaches an action step through the calling step's `env`, or by naming the input that carries it.
                if (outerEnvToken || tokenInputs.some((name) => referencesInput({ step: inner, name }))) {
                    const what = inner.run !== undefined
                        ? stepTokenReach({
                            text: inner.run,
                            baseDirs: [],
                            ...(inner.shell === undefined ? {} : { shell: inner.shell })
                        })
                        : inner.uses !== undefined
                            ? `hands it to the action \`${inner.uses}\`, whose code the check does not read`
                            : undefined;
                    if (what !== undefined)
                        reach.push({
                            line: step.line,
                            what: `a step of the local action \`${step.uses.raw}\` (used at line ${step.line}) ${what}`
                        });
                }
                if (inner.run !== undefined) {
                    // A composite step runs where its own `working-directory` says (an expression is not known), not
                    // where the calling step or the job's default does.
                    const placed = placeStep({ job, step: inner, checkouts, composite: true });
                    readShell({
                        text: inner.run,
                        baseDirs: placed.baseDirs,
                        workspaceIsRoot: placed.workspaceIsRoot,
                        foreignDirs,
                        ...(placed.why === undefined && !external
                            ? {}
                            : { unplacedWhy: placed.why ?? 'the action comes from another repository' }),
                        ...(external ? { actionPathVars: inner.actionPathVars } : {})
                    });
                }
                if (isChangesetsAction(inner.uses) && changesetsPublishesPackages(inner.with)) {
                    livePublish = true;
                }
                if (inner.uses !== undefined &&
                    !inner.local &&
                    actionStepIsCode({ raw: inner.uses, withInputs: inner.with, commandsRunCode }))
                    runsOtherCode = true;
                if (inner.uses !== undefined &&
                    !inner.local &&
                    installsThroughAction({ uses: inner.uses, with: inner.with }))
                    runsCode = true;
                if (inner.uses !== undefined)
                    for (const value of Object.values(inner.with))
                        readInput(value, []);
            }
        }
    }
    // A publish the text names with an unknown word is, in a job with an npm token, still a publish for
    // the token rules; without one it is a possible publish for a person to confirm. Printed text
    // never classifies a job.
    // A dry run or preview is not a publish: a job whose only publish is one is not a publishing job.
    const confirmed = livePublish || (wordPublish && npmToken);
    return {
        jobId: job.id,
        runText: runs.join('\n'),
        holdsPublishCredential: idToken || npmToken,
        holdsIdToken: idToken,
        holdsNpmToken: npmToken,
        runsPublishCommand: confirmed,
        runsLivePublish: livePublish || (wordPublish && npmToken),
        possiblePublish: (printedPublish || wordPublish || topLevelMissing) && !confirmed && idToken,
        commandTooDeep: tooDeep,
        runsRepositoryCode: runsCode,
        runsOtherCode,
        npmTokenReach: npmToken ? reach : [],
        unreadableActions: unreadable,
        blockedNpmUpgrades: blockedUpgrades,
        unresolvedScripts: [...unresolved],
        unplacedScripts: unplaced
    };
};
const repo_scan_classify = ({ model, jobs }) => {
    if (model.parseError !== undefined)
        return 'unparseable';
    if (model.jobs.some((job) => job.uses !== undefined && isSharedCallee(job.uses)))
        return 'shared-caller';
    if (jobs.some((job) => job.holdsPublishCredential && job.runsPublishCommand))
        return 'bespoke-publisher';
    return 'not-in-scope';
};
const listWorkflowFiles = (root) => {
    // The workflow directory itself is only listed when no part of its path is a link.
    if (linkedParent({ root, relative: WORKFLOW_DIR }) !== undefined)
        return [];
    const dir = (0,external_node_path_namespaceObject.join)(root, WORKFLOW_DIR);
    if (!(0,external_node_fs_namespaceObject.existsSync)(dir))
        return [];
    return (0,external_node_fs_namespaceObject.readdirSync)(dir)
        .filter((name) => /\.ya?ml$/i.test(name))
        .sort()
        .map((name) => `${WORKFLOW_DIR}/${name}`);
};
/**
 * Reads one workflow entry without following links. A directory is not a
 * workflow file and is skipped; any other entry that is not a regular file
 * (a link, for example) is reported as unreadable instead of being followed.
 */
const readWorkflow = ({ root, file }) => {
    const path = (0,external_node_path_namespaceObject.join)(root, file);
    const read = readRegularFile({ path, maxBytes: MAX_WORKFLOW_BYTES });
    if (read.kind === 'directory')
        return undefined;
    if (read.kind === 'missing' || read.kind === 'not-regular') {
        return unreadableWorkflow({ file, reason: 'the entry is not a regular file and was not read' });
    }
    if (read.kind === 'too-large') {
        return unreadableWorkflow({ file, reason: `file is larger than ${MAX_WORKFLOW_BYTES} bytes` });
    }
    return parseWorkflow({ file, text: read.text });
};
/**
 * Events that can start a workflow. A reusable workflow is started by whatever
 * starts its local callers, so its entry events are the union over them; with no
 * local caller it stays callable from outside and reports `workflow_call`.
 */
const entryEventsOf = ({ file, models, callers, seen }) => {
    const model = models.get(file);
    if (!model || seen.has(file))
        return [];
    const visited = new Set(seen).add(file);
    const own = model.events.filter((event) => event.name !== 'workflow_call');
    const reusable = model.events.find((event) => event.name === 'workflow_call');
    if (!reusable)
        return own;
    const localCallers = callers.get(file) ?? [];
    if (localCallers.length === 0)
        return [...own, reusable];
    const inherited = localCallers.flatMap((caller) => entryEventsOf({ file: caller, models, callers, seen: visited }));
    return [...own, ...inherited];
};
/**
 * The workflow file a job calls inside this repository, or undefined. A call by
 * `./.github/workflows/<file>` and a call by `<this repository>/.github/workflows/<file>@<ref>`
 * both reach a file of this tree, so both count as local callers.
 */
const localCallee = ({ uses, repository }) => {
    if (uses.local) {
        return uses.raw.startsWith(LOCAL_WORKFLOW_PREFIX) ? uses.raw.replace(/^\.\//, '') : undefined;
    }
    if (repository !== '' &&
        `${uses.owner}/${uses.repo}` === repository.toLowerCase() &&
        uses.path.startsWith(`${WORKFLOW_DIR}/`))
        return uses.path;
    return undefined;
};
const scanRepo = ({ root, repository = '' }) => {
    const models = new Map();
    const linked = linkedParent({ root, relative: WORKFLOW_DIR });
    if (linked !== undefined) {
        // Reported as an unreadable workflow so the run fails instead of passing over a tree it never read.
        models.set(WORKFLOW_DIR, unreadableWorkflow({
            file: WORKFLOW_DIR,
            reason: `\`${linked}\` is a link and was not followed`
        }));
    }
    for (const file of listWorkflowFiles(root)) {
        const model = readWorkflow({ root, file });
        if (model)
            models.set(file, model);
    }
    const callers = new Map();
    for (const model of models.values()) {
        for (const job of model.jobs) {
            const callee = job.uses ? localCallee({ uses: job.uses, repository }) : undefined;
            if (callee !== undefined)
                callers.set(callee, [...(callers.get(callee) ?? []), model.file]);
        }
    }
    const reader = createScriptReader(root);
    const files = [...models.values()].map((model) => {
        const env = {
            root,
            reader,
            calleeContext: model.file === CALLEE_PATH && sameRepository({ a: repository, b: CALLEE_REPOSITORY }),
            reusable: model.events.length > 0 &&
                model.events.every((event) => event.name === 'workflow_call') &&
                (callers.get(model.file) ?? []).length === 0,
            repository
        };
        const jobs = model.jobs.map((job) => scanJob({ job, env }));
        return {
            model,
            class: repo_scan_classify({ model, jobs }),
            jobs,
            entryEvents: entryEventsOf({ file: model.file, models, callers, seen: new Set() }),
            localCallers: callers.get(model.file) ?? []
        };
    });
    return { root, files };
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/rules/bespoke-publisher.ts


/** Rules a dated in-file marker may waive. */
const PUBLISHER_WAIVABLE_RULES = (/* unused pure expression or super */ null && ([
    'publisher/split',
    'publisher/no-cache',
    'publisher/environment',
    'publisher/events',
    // Waivable for now; move it to the never-waivable list if a publishing dispatch is ever disallowed outright.
    'publisher/publishing-dispatch',
    'publisher/unreadable-local-action',
    'publisher/possible-publish',
    // Waivable: whether the token can publish is not visible from the repository, so a code owner confirms its scope.
    'publisher/npm-token-unconfined'
]));
/**
 * Rules no marker may waive: the publishing credential in a job that runs
 * repository or dependency code and an event that lets untrusted input start a
 * publisher. A marker naming one of these is invalid.
 */
const PUBLISHER_NEVER_WAIVABLE_RULES = (/* unused pure expression or super */ null && ([
    'publisher/id-token-with-code',
    'publisher/token-with-code',
    'publisher/pull-request-target'
]));
const UNCLASSIFIED_ID_TOKEN_RULE = 'publisher/unclassified-id-token';
const POSSIBLE_PUBLISH_RULE = 'publisher/possible-publish';
const UNREADABLE_LOCAL_ACTION_RULE = 'publisher/unreadable-local-action';
const UNCLASSIFIED_NPM_TOKEN_RULE = 'publisher/unclassified-npm-token';
const NPM_TOKEN_UNCONFINED_RULE = 'publisher/npm-token-unconfined';
const finding = ({ ruleId, model, line, message, severity = 'error' }) => ({ ruleId, file: model.file, line, message, severity });
/** True when the shell text installs dependencies, runs a build, test or lint script, or runs a repository tool. */
const runsRepositoryCode = (runText) => analyzeShell({ text: runText }).runsCode;
const holdsIdToken = (job) => job.effectivePermissions.all === 'write-all' ||
    job.effectivePermissions.scopes['id-token'] === 'write';
const otherWriteScopes = (job) => Object.entries(job.effectivePermissions.scopes)
    .filter(([scope, level]) => level === 'write' && scope !== 'id-token')
    .map(([scope]) => scope);
const publishingJobs = (scan) => {
    const out = [];
    for (const job of scan.model.jobs) {
        const info = scan.jobs.find((candidate) => candidate.jobId === job.id);
        if (info?.holdsPublishCredential && info.runsPublishCommand)
            out.push({ job, info });
    }
    return out;
};
/** Names the npm self-upgrade the check refused and how to make it acceptable. */
const upgradeAdvice = (info) => {
    const [command] = info.blockedNpmUpgrades;
    if (command === undefined)
        return '';
    const shown = command.length > 80 ? `${command.slice(0, 77)}...` : command;
    return ` It judged \`${shown}\`: pin an exact version (\`npm install -g npm@<x.y.z>\`) and keep the registry unchanged in that job (no registry, \`.npmrc\` or npm config text in it), or move the publish onto the shared release workflow.`;
};
const splitFindings = (params) => {
    const { model, scan } = params;
    const out = [];
    const top = model.permissions;
    const topCredential = top.all === 'write-all' || top.scopes['id-token'] === 'write';
    if (topCredential && model.jobs.length > 1) {
        out.push(finding({
            ruleId: 'publisher/split',
            model,
            line: top.line,
            message: 'The publishing credential must be granted in the publishing job only; remove it from the workflow-level `permissions` and set it on that job.'
        }));
    }
    for (const { job, info } of publishingJobs(scan)) {
        // A long-lived npm token is judged by the same allowlist as confinement: any command the allowlist
        // does not clear counts as repository code, besides the publish command itself.
        if (info.runsRepositoryCode ||
            (info.holdsNpmToken && info.runsLivePublish && info.runsOtherCode)) {
            // The token and the OIDC credential each have their own never-waivable id, so a marker for
            // another condition (the permissions rules, say) can never silence either.
            const idToken = holdsIdToken(job);
            out.push(finding({
                ruleId: idToken ? 'publisher/id-token-with-code' : 'publisher/token-with-code',
                model,
                line: job.line,
                message: `Job \`${job.id}\` publishes with ${idToken ? 'the `id-token: write` credential' : 'a long-lived npm token'} and must not also run a dependency install, build, test or lint command; run those in an earlier job and pass the result as an artifact.${upgradeAdvice(info)}${info.commandTooDeep ? ' A command in it nests wrappers more deeply than the check reads, so it is treated as one that runs code.' : ''}`
            }));
        }
        if (job.defaultTokenPermissions) {
            out.push(finding({
                ruleId: 'publisher/split',
                model,
                line: job.line,
                message: `Job \`${job.id}\` must declare its own \`permissions\` block.`
            }));
        }
        else {
            const scopes = otherWriteScopes(job);
            if (job.effectivePermissions.all === 'write-all' || scopes.length > 0) {
                const named = scopes.length > 0 ? ` (${scopes.map((s) => `\`${s}\``).join(', ')})` : '';
                out.push(finding({
                    ruleId: 'publisher/split',
                    model,
                    line: job.effectivePermissions.line || job.line,
                    message: `Job \`${job.id}\` must hold no write scope other than the publishing credential${named}.`
                }));
            }
        }
    }
    return out;
};
const CACHE_ACTION = /^actions\/cache(?:\/(?:restore|save))?$/i;
const SETUP_NODE_ACTION = /^actions\/setup-node$/i;
/** From this major version `actions/setup-node` caches dependencies unless told not to. */
const SETUP_NODE_DEFAULT_CACHE_MAJOR = 5;
const actionName = (step) => step.uses && !step.uses.local
    ? `${step.uses.owner}/${step.uses.repo}${step.uses.path === '' ? '' : `/${step.uses.path}`}`
    : undefined;
/**
 * `actions/setup-node` from v5 caches dependencies on its own when `package.json`
 * has a `packageManager` field (v6 narrowed that to npm), and
 * `package-manager-cache: false` turns that off. The workflow file cannot show
 * what `package.json` says, so the opt-out is required whenever the action's
 * major version is 5 or later, or
 * cannot be told (a branch, or a commit SHA with no version comment). A commit
 * SHA is pinned with the version in a trailing comment on the `uses:` line
 * (`@<sha> # v4.4.0`); that comment supplies the major version.
 */
const bespoke_publisher_FULL_SHA = /^[0-9a-f]{40}$/i;
/** The major version in the comment that trails a step's `uses:` line, if there is one. */
const commentMajor = ({ step, lines }) => {
    const raw = step.uses?.raw ?? '';
    const first = lines[step.line - 1] ?? '';
    const indent = first.length - first.trimStart().length;
    for (let index = step.line - 1; index < Math.min(lines.length, step.line + 40); index += 1) {
        const text = lines[index] ?? '';
        if (index > step.line - 1 &&
            /^\s*-\s/.test(text) &&
            text.length - text.trimStart().length <= indent)
            return undefined;
        const at = text.indexOf(raw);
        if (at < 0 || !/uses:\s*["']?$/.test(text.slice(0, at)))
            continue;
        return /\s#\s*v?(\d+)(?:\.\d+){0,2}(?:\s|$)/.exec(text.slice(at + raw.length))?.[1];
    }
    return undefined;
};
const setupNodeCachesByDefault = ({ step, lines }) => {
    const name = actionName(step);
    if (name === undefined || !SETUP_NODE_ACTION.test(name))
        return false;
    if (step.with['package-manager-cache']?.trim().toLowerCase() === 'false')
        return false;
    const ref = step.uses?.ref ?? '';
    const major = bespoke_publisher_FULL_SHA.test(ref)
        ? commentMajor({ step, lines })
        : /^v?(\d+)(?:\.\d+){0,2}$/.exec(ref)?.[1];
    return major === undefined || Number(major) >= SETUP_NODE_DEFAULT_CACHE_MAJOR;
};
const cacheProblem = ({ step, lines }) => {
    const name = actionName(step);
    if (name !== undefined && CACHE_ACTION.test(name))
        return 'remove the cache action';
    const cache = step.with['cache'];
    if (cache !== undefined && cache.trim() !== '' && cache.trim() !== 'false')
        return 'remove the `cache` input';
    if (setupNodeCachesByDefault({ step, lines }))
        return 'set `package-manager-cache: false` on the setup action, which caches by default';
    return undefined;
};
const cacheFindings = ({ model }) => {
    const lines = model.text.split('\n');
    return model.jobs.flatMap((job) => job.steps.flatMap((step) => {
        const problem = cacheProblem({ step, lines });
        if (problem === undefined)
            return [];
        return [
            finding({
                ruleId: 'publisher/no-cache',
                model,
                line: step.line,
                message: `Job \`${job.id}\` must not use a dependency or build cache; ${problem}.`
            })
        ];
    }));
};
const environmentFindings = (params) => publishingJobs(params.scan).flatMap(({ job }) => {
    const { environment } = job;
    if (environment.kind === 'literal' && environment.name.trim() !== '')
        return [];
    const how = environment.kind === 'expression'
        ? 'a literal name, not an expression'
        : 'a literal `environment:` name';
    return [
        finding({
            ruleId: 'publisher/environment',
            model: params.model,
            line: job.line,
            message: `Publishing job \`${job.id}\` must declare ${how}.`
        })
    ];
});
const pushProblem = ({ event, defaultBranch }) => {
    if (event.tags !== undefined || event.tagsIgnore !== undefined)
        return '`push` must not declare `tags` or `tags-ignore`; publish from the default branch only.';
    const branches = event.branches ?? [];
    if (branches.length === 0 || branches.some((branch) => branch !== defaultBranch))
        return `\`push\` must be limited to \`branches: [${defaultBranch}]\`.`;
    return undefined;
};
const eventFindings = ({ model, scan, context }) => {
    const out = [];
    const fallbackLine = model.events[0]?.line ?? 1;
    for (const event of scan.entryEvents) {
        const line = model.events.includes(event) ? event.line : fallbackLine;
        const where = model.events.includes(event) ? '' : ' (started through a calling workflow)';
        const add = (ruleId, message) => out.push(finding({ ruleId, model, line, message: `${message}${where}` }));
        switch (event.name) {
            case 'pull_request_target':
                add('publisher/pull-request-target', 'A workflow that publishes must not start on `pull_request_target`.');
                break;
            case 'workflow_dispatch':
                add('publisher/publishing-dispatch', 'A workflow that publishes must not start on `workflow_dispatch`.');
                break;
            case 'push': {
                const problem = pushProblem({ event, defaultBranch: context.defaultBranch });
                if (problem)
                    add('publisher/events', problem);
                break;
            }
            case 'release': {
                const types = event.types ?? [];
                if (types.length !== 1 || types[0] !== 'published')
                    add('publisher/events', '`release` must be limited to `types: [published]`.');
                break;
            }
            case 'workflow_call':
                // No caller in this repository: whatever starts it is out of sight, so it cannot be checked.
                add('publisher/events', 'A reusable workflow that publishes has no caller in this repository, so the events that start it cannot be checked; call it from a workflow in this repository.');
                break;
            default:
                add('publisher/events', `A workflow that publishes must start only on \`push\` to the default branch or on \`release\` with \`types: [published]\`, not \`${event.name}\`.`);
        }
    }
    return out;
};
/** Workflows of the canonical repository are checked in their own right; any other reusable workflow is not seen into. */
const callsKnownPipelinesWorkflow = (job) => job.uses !== undefined &&
    !job.uses.local &&
    sameRepository({ a: `${job.uses.owner}/${job.uses.repo}`, b: CALLEE_REPOSITORY });
const unresolvedNote = (info) => {
    const names = info?.unresolvedScripts ?? [];
    const unplaced = info?.unplacedScripts ?? [];
    if (names.length === 0)
        return unplaced.length === 0
            ? ''
            : ` ${unplaced.map(({ name, reason }) => `could not resolve ${name}: ${reason}`).join('; ')}.`;
    const shown = names.map((n) => `\`${n}\``).join(', ');
    const base = ` It runs ${shown}, which no package.json the check reads defines`;
    return unplaced.length === 0
        ? `${base}.`
        : `${base}; ${unplaced.map(({ name, reason }) => `could not resolve ${name}: ${reason}`).join('; ')}.`;
};
const unclassifiedNotices = ({ params, jobs }) => jobs
    .filter((job) => !callsKnownPipelinesWorkflow(job))
    .flatMap((job) => {
    const info = params.scan.jobs.find((candidate) => candidate.jobId === job.id);
    // The unreadable-action error already says why this job cannot be classified.
    if (info !== undefined && info.unreadableActions.length > 0)
        return [];
    const out = [];
    if (info?.possiblePublish) {
        // One finding stands for the job: it replaces the notices, and a marker waives it.
        return [
            finding({
                ruleId: POSSIBLE_PUBLISH_RULE,
                model: params.model,
                line: job.line,
                message: `Job \`${job.id}\` holds \`id-token: write\` and names a package publish in text the check cannot confirm runs one (printed text, or a word between the tool and \`publish\` that may be a script name); a publish written as \`<package manager> publish\` is a publisher without a waiver, so reword it if it publishes, or ask a code owner to waive this finding if it does not.${unresolvedNote(info)}`
            })
        ];
    }
    if (holdsIdToken(job)) {
        out.push(finding({
            ruleId: UNCLASSIFIED_ID_TOKEN_RULE,
            model: params.model,
            line: job.effectivePermissions.line || job.line,
            severity: 'notice',
            message: `Job \`${job.id}\` holds \`id-token: write\` but is not recognised as a release job; confirm it does not publish a package.${unresolvedNote(info)}`
        }));
    }
    if (info?.holdsNpmToken && info.npmTokenReach.length > 0) {
        const shown = info.npmTokenReach
            .slice(0, 3)
            .map(({ what }) => what)
            .join('; ');
        const more = info.npmTokenReach.length > 3 ? `; and ${info.npmTokenReach.length - 3} more` : '';
        out.push(finding({
            ruleId: NPM_TOKEN_UNCONFINED_RULE,
            model: params.model,
            line: job.line,
            message: `Job \`${job.id}\` holds an npm token that code in the job can reach: ${shown}${more}. The check cannot see whether the token can publish. Pass it only to an install run with \`--ignore-scripts\` (and \`--ignore-pnpmfile\` for pnpm), or add a code-owner-reviewed \`release-conformance-exception\` marker for \`${NPM_TOKEN_UNCONFINED_RULE}\` whose reason names who confirmed the token's scope and where.${unresolvedNote(info)}`
        }));
    }
    else if (info?.holdsNpmToken) {
        out.push(finding({
            ruleId: UNCLASSIFIED_NPM_TOKEN_RULE,
            model: params.model,
            line: job.line,
            severity: 'notice',
            message: `Job \`${job.id}\` holds an npm token but is not recognised as a release job; confirm it does not publish a package.${unresolvedNote(info)}`
        }));
    }
    return out;
});
/**
 * A job that holds a publishing credential and uses a local action the check
 * cannot read: whatever that action runs is out of sight, so the job cannot be
 * classified. Waivable with a dated marker; never part of the reference downgrade.
 */
const unreadableActionFindings = (params) => params.model.jobs.flatMap((job) => {
    const info = params.scan.jobs.find((candidate) => candidate.jobId === job.id);
    if (!info?.holdsPublishCredential)
        return [];
    return info.unreadableActions.map(({ path, reason }) => finding({
        ruleId: UNREADABLE_LOCAL_ACTION_RULE,
        model: params.model,
        line: job.line,
        message: `Job \`${job.id}\` holds a publishing credential and uses the local action \`${path}\`, which the check cannot read (${reason}); use an action under \`.github/actions/\` or move its steps into the workflow.`
    }));
});
/**
 * Findings for every file outside both rule sets: a notice for each job holding
 * `id-token: write` or an npm token that is not recognised as a release job,
 * and an error for a credential-holding job whose local action cannot be read.
 */
const checkUnclassifiedJobs = (params) => [
    ...unreadableActionFindings(params),
    ...unclassifiedNotices({ params, jobs: params.model.jobs })
];
const checkBespokePublisher = (params) => {
    // A job that only runs a dry-run publish is still scanned for a reachable token: adding `--dry-run` to a
    // leaking job must not remove the finding.
    const publishing = new Set(publishingJobs(params.scan)
        .filter(({ info }) => info.runsLivePublish)
        .map(({ job }) => job.id));
    return [
        ...splitFindings(params),
        ...cacheFindings(params),
        ...environmentFindings(params),
        ...eventFindings(params),
        ...unreadableActionFindings(params),
        ...unclassifiedNotices({
            params,
            jobs: params.model.jobs.filter((job) => !publishing.has(job.id))
        })
    ];
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/rules/registry-runner.ts









/** A registry-fetching runner anywhere a command can run. A dated in-file marker may waive it. */
const REGISTRY_RUNNER_RULE = 'runner/registry-fetch';
/**
 * The same condition in a job that holds a credential. A separate id, because a marker
 * waives by id and this one must never be waivable.
 */
const REGISTRY_RUNNER_CREDENTIAL_RULE = 'runner/registry-fetch-with-credential';
const ACTIONS_DIR = '.github/actions';
/** Directory depth the listing of `.github/actions` descends; actions used from elsewhere are reached by reference. */
const MAX_ACTION_DEPTH = 16;
const MAX_ACTION_DIRECTORIES = 400;
/**
 * Where the shared workflows of the canonical repository check out their own repository (the whole
 * repository, or the guard action alone), so a local `uses:` under these paths resolves into this tree.
 */
const SELF_CHECKOUT_PREFIXES = ['.pipelines/', '.pipelines-guard/'];
/** `with:` inputs that hold prose (a pull-request body, a message): their backticks mark code and nothing in them is a parsed command. */
const PROSE_KEY = /body|title|message|description|comment|text|summary|notes?|label|content|header|footer/i;
/**
 * Runners named by a piece of shell text, plus those in the body of a package script the text runs
 * (and, in a job holding `id-token: write`, of the scripts those bodies run, the same reading the publish
 * detection uses, so a wrapper cannot hide a runner). In a credential context a text-level
 * test adds a hit for every runner word the parser did not confirm, wherever it stands (a quoted
 * argument, a heredoc, a prose input), except in the two search-command forms the text test excuses.
 * `prose` text is never parsed as commands, so only the text-level test sees it.
 */
const runnersIn = ({ text, baseDirs, reader, credential, followNested = false, prose = false, claudeArgs = false }) => {
    const hits = [];
    const read = ({ body, viaScript, dirs }) => {
        const facts = prose ? undefined : shell_commands_analyzeShell({ text: body, baseDirs: dirs });
        const unmatched = [];
        for (const site of facts?.runnerSites ?? []) {
            unmatched.push(site.runner);
            hits.push({
                runner: site.runner,
                ...(viaScript === undefined ? { snippet: site.segment } : { viaScript })
            });
        }
        if (credential)
            for (const found of textRunnerHits(body, { claudeArgs })) {
                const at = unmatched.indexOf(found.runner);
                if (at >= 0)
                    unmatched.splice(at, 1);
                else
                    hits.push({
                        runner: found.runner,
                        ...(viaScript === undefined ? { snippet: found.line } : { viaScript })
                    });
            }
        return facts;
    };
    const facts = read({ body: text, dirs: baseDirs });
    // A job without `id-token: write` reads only the scripts the text runs. A job with it also reads the
    // scripts their bodies run, through the same reader and the same references the publish detection
    // follows, each script once (which also ends a cycle).
    const seen = new Set();
    const readScript = ({ ref, deeper }) => {
        const { bodies, bodyDirs } = reader.lookup(ref);
        for (const [index, body] of bodies.entries()) {
            const inner = read({ body, viaScript: ref.name, dirs: [] });
            if (!deeper || inner === undefined)
                continue;
            for (const next of inner.scripts) {
                const nestedScript = nestedRef({ inner: next, outer: ref, bodyDir: bodyDirs[index] });
                const key = scriptKey(nestedScript);
                if (seen.has(key))
                    continue;
                seen.add(key);
                readScript({ ref: nestedScript, deeper });
            }
        }
    };
    for (const ref of facts?.scripts ?? []) {
        seen.add(scriptKey(ref));
        readScript({ ref, deeper: followNested });
    }
    return hits;
};
/** `anthropics/claude-code-action` pinned to a full commit SHA: the only action whose `claude_args` the check knows. */
const isPinnedClaudeAction = (uses) => uses !== undefined &&
    !uses.local &&
    uses.owner === 'anthropics' &&
    uses.repo === 'claude-code-action' &&
    uses.path === '' &&
    /^[0-9a-f]{40}$/i.test(uses.ref);
const GITHUB_TOKEN_ONLY = /^\$\{\{\s*(?:secrets\s*\.\s*GITHUB_TOKEN|github\s*\.\s*token)\s*\}\}$/i;
/**
 * True when the text reads any secret other than the workflow's own `GITHUB_TOKEN`, by name or
 * dynamically (`secrets[matrix.name]`, `toJSON(secrets)`), which can reach any of them.
 */
const readsSecret = (text) => secretReferences(text).some((name) => name.toUpperCase() !== 'GITHUB_TOKEN') ||
    usesSecretsDynamically(text);
/**
 * Whether a job holds a credential for this rule. Wider than the publishing-credential test the other
 * rules use: a registry fetch beside any secret (a deploy token, say) runs unvetted code with it, so
 * any secret except `GITHUB_TOKEN` counts, wherever the job references it: `env`, a `with:` value,
 * `run:` text, or `secrets:` on a reusable-workflow call (`inherit`, or any value that is not only
 * `GITHUB_TOKEN`). A job also holds `id-token: write` when it declares no permissions and a local
 * caller job grants it.
 */
const holdsCredential = ({ job, info, inheritsIdToken }) => inheritsIdToken ||
    info?.holdsPublishCredential === true ||
    job.secrets.inherit ||
    Object.values(job.secrets.values).some((value) => !GITHUB_TOKEN_ONLY.test(value.trim())) ||
    [...job.envSecretRefs, ...job.steps.flatMap((step) => step.envSecretRefs)].some(({ expression }) => readsSecret(expression)) ||
    Object.values(job.withValues).some(readsSecret) ||
    job.steps.some((step) => (step.run !== undefined && readsSecret(step.run)) ||
        Object.values(step.with).some(readsSecret));
/**
 * The credential-free case is a notice for now (the checker has only `error` and `notice`): reported,
 * never failing the run. The credentialed ids are always errors.
 */
const severityFor = (credential) => (credential ? 'error' : 'notice');
const messageFor = ({ hit, credential }) => {
    const how = hit.viaScript === undefined
        ? `\`${hit.runner}\``
        : `\`${hit.runner}\` (in package script \`${hit.viaScript}\`)`;
    return `${how} fetches a package from the registry at run time, so the lockfile does not cover what runs${credential ? ' in a job that holds a credential' : ''}; add the tool as a dependency and run it with \`pnpm exec\`.`;
};
/** The path a local `uses:` names, or one in this repository (`<this repository>/x/y@<ref>`); else undefined. */
const localPath = ({ uses, repository }) => {
    if (uses.local)
        return uses.path;
    if (repository !== '' && `${uses.owner}/${uses.repo}` === repository.toLowerCase())
        return uses.path;
    return undefined;
};
/** True when a local `uses:` path has a `..` segment: it may leave the tree, so it is not read. */
const climbsOut = ({ uses, repository }) => (localPath({ uses, repository }) ?? '').split('/').includes('..');
/**
 * Repository-relative directories a local `uses:` reaches: `./x/y`, a trailing slash, `./` for the root
 * action, and `<this repository>/x/y@<ref>`, which GitHub resolves to the same checkout. Empty for
 * anything that is not a path inside the tree, and for a path with a `..` segment. In the canonical
 * repository a `.pipelines/` path is the mapped path; when the tree also holds a directory at the
 * literal path, both are read, so a mapped benign action cannot hide a literal one.
 */
const actionDirectories = ({ uses, repository, root }) => {
    const given = localPath({ uses, repository });
    if (given === undefined || climbsOut({ uses, repository }))
        return [];
    const clean = (value) => {
        const path = external_node_path_namespaceObject.posix.normalize(value === '' ? '.' : value).replace(/\/+$/, '');
        return path === '' ? '.' : path;
    };
    const usable = (path) => path !== '..' && !path.startsWith('../') && !external_node_path_namespaceObject.posix.isAbsolute(path);
    const literal = clean(given.replace(/^\.\//, ''));
    let mapped = given.replace(/^\.\//, '');
    // Only the canonical repository's own run identity (never a value read from the tree) maps these paths.
    if (sameRepository({ a: repository, b: CALLEE_REPOSITORY }))
        for (const prefix of SELF_CHECKOUT_PREFIXES)
            if (mapped.startsWith(prefix))
                mapped = mapped.slice(prefix.length);
    const found = [clean(mapped)];
    if (literal !== found[0] &&
        (0,external_node_fs_namespaceObject.existsSync)((0,external_node_path_namespaceObject.join)(root, literal)) &&
        linkedParent({ root, relative: literal }) === undefined)
        found.push(literal);
    return found.filter(usable);
};
/** Directories under `.github/actions` that hold an action file, without following links. */
const listActionDirectories = (root) => {
    if (linkedParent({ root, relative: ACTIONS_DIR }) !== undefined)
        return [];
    const found = [];
    let visited = 0;
    const walk = (dir, depth) => {
        if (visited >= MAX_ACTION_DIRECTORIES)
            return;
        visited += 1;
        let entries;
        try {
            entries = (0,external_node_fs_namespaceObject.readdirSync)((0,external_node_path_namespaceObject.join)(root, dir), { withFileTypes: true });
        }
        catch {
            return;
        }
        if (entries.some((e) => e.isFile() && /^action\.ya?ml$/.test(e.name)))
            found.push(dir);
        if (depth >= MAX_ACTION_DEPTH)
            return;
        for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1)))
            if (entry.isDirectory() && entry.name !== 'node_modules')
                walk(external_node_path_namespaceObject.posix.join(dir, entry.name), depth + 1);
    };
    walk(ACTIONS_DIR, 0);
    return found;
};
const registry_runner_isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Reads the composite action in a repository directory (any directory), without following links. */
const readComposite = ({ root, directory }) => {
    const linked = linkedParent({ root, relative: directory });
    if (linked !== undefined)
        return {
            kind: 'unreadable',
            reason: `\`${linked}\` is a link, which the check does not follow`
        };
    for (const name of ['action.yml', 'action.yaml']) {
        let text;
        try {
            const read = readRegularFile({
                path: (0,external_node_path_namespaceObject.join)(root, directory, name),
                maxBytes: MAX_WORKFLOW_BYTES
            });
            if (read.kind === 'missing' || read.kind === 'directory')
                continue;
            if (read.kind !== 'text')
                return { kind: 'unreadable', reason: `\`${name}\` is not a readable regular file` };
            text = read.text;
        }
        catch {
            return { kind: 'unreadable', reason: `\`${name}\` could not be read` };
        }
        const counter = new dist/* LineCounter */.HN();
        const doc = (0,dist/* parseDocument */.Tp)(text, { lineCounter: counter });
        if (doc.errors.length > 0)
            return { kind: 'unreadable', reason: 'it could not be parsed' };
        let raw;
        try {
            raw = doc.toJS({ maxAliasCount: 50 });
        }
        catch {
            return { kind: 'unreadable', reason: 'it could not be parsed' };
        }
        const runs = registry_runner_isRecord(raw) ? raw['runs'] : undefined;
        if (!registry_runner_isRecord(runs))
            return { kind: 'unreadable', reason: 'it has no `runs` block' };
        if (runs['using'] !== 'composite')
            return { kind: 'other' };
        const list = runs['steps'];
        if (!Array.isArray(list))
            return { kind: 'unreadable', reason: 'it has no `steps` list' };
        const lineAt = (path) => {
            const node = doc.getIn(path, true);
            return (0,dist/* isNode */.Ll)(node) && node.range ? counter.linePos(node.range[0]).line : 0;
        };
        const steps = list.map((entry, index) => {
            const step = registry_runner_isRecord(entry) ? entry : {};
            const out = {
                with: {},
                line: lineAt(['runs', 'steps', index]) || lineAt(['runs', 'steps']) || 1
            };
            if (typeof step['run'] === 'string')
                out.run = step['run'];
            if (typeof step['uses'] === 'string')
                out.uses = step['uses'];
            if (registry_runner_isRecord(step['with']))
                for (const [key, value] of Object.entries(step['with']))
                    out.with[key] = String(value);
            return out;
        });
        return {
            kind: 'composite',
            file: directory === '.' ? name : `${directory}/${name}`,
            text,
            steps
        };
    }
    return { kind: 'unreadable', reason: 'no `action.yml` was found there' };
};
/**
 * Line of a command in a file: the first line at or after `from` that holds the start of its text, so
 * an identical line earlier in the file is not taken for it. Falls back to `from`.
 */
const lineIn = ({ lines, from, snippet }) => {
    const start = Math.max(from, 1);
    if (snippet === undefined)
        return start;
    const first = snippet
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l !== '') ?? '';
    const words = first.split(/\s+/);
    for (const needle of [first, words.slice(0, 3).join(' '), words[0] ?? '']) {
        if (needle === '')
            continue;
        for (let at = start - 1; at < lines.length; at += 1)
            if ((lines[at] ?? '').includes(needle))
                return at + 1;
    }
    return start;
};
/** A stand-in for an action file, so a marker comment in it is read like one in a workflow. */
const actionAsFile = ({ file, text }) => ({
    model: {
        file,
        text,
        events: [],
        permissions: { present: false, scopes: {}, line: 0 },
        jobs: []
    },
    class: 'not-in-scope',
    jobs: [],
    entryEvents: [],
    localCallers: []
});
/**
 * `runner/registry-fetch`: no registry-fetching runner (`npx`, `pnpx`, `bunx`, `bun x`, `npm exec`,
 * `npm x`, `pnpm dlx`, `yarn dlx`) in any workflow step or `with:` string, in a composite action the
 * repository has or uses, or in a package script a command runs (one level, or the whole chain of
 * scripts in a job holding `id-token: write`; a root install reads every workspace package's
 * install-time scripts). It reads every workflow, not only the release ones: a fetch
 * at run time bypasses the lockfile wherever it happens. `pnpm exec` resolves from the lockfile and is
 * allowed. In a job that holds a credential the finding carries the never-waivable id, and so does
 * any runner word the text-level test finds that the parser did not confirm. A composite action counts
 * as credentialed when a credential job uses it, directly or through other actions.
 */
const checkRegistryRunners = ({ scan, repository }) => {
    const reader = createScriptReader(scan.root);
    const findings = [];
    /** Local caller jobs of each workflow file, for `id-token: write` a callee job inherits. */
    const callerJobs = new Map();
    for (const file of scan.files)
        for (const job of file.model.jobs) {
            const callee = job.uses ? localCallee({ uses: job.uses, repository }) : undefined;
            if (callee !== undefined)
                callerJobs.set(callee, [...(callerJobs.get(callee) ?? []), { file: file.model.file, job }]);
        }
    const grantsIdToken = (job) => job.effectivePermissions.all === 'write-all' ||
        job.effectivePermissions.scopes['id-token'] === 'write';
    const callerGrants = (path, seen) => {
        if (seen.has(path))
            return false;
        seen.add(path);
        return (callerJobs.get(path) ?? []).some(({ file, job }) => grantsIdToken(job) || (job.defaultTokenPermissions && callerGrants(file, seen)));
    };
    const emit = ({ file, lines, from, hits, credential }) => {
        for (const hit of hits) {
            findings.push({
                ruleId: credential ? REGISTRY_RUNNER_CREDENTIAL_RULE : REGISTRY_RUNNER_RULE,
                file,
                line: lineIn({ lines, from, snippet: hit.snippet }),
                message: messageFor({ hit, credential }),
                severity: severityFor(credential)
            });
        }
    };
    /** Steps' text, shared by workflow jobs and composite actions. */
    const readStep = ({ step, baseDirs, credential, followNested = false }) => {
        const hits = [];
        if (step.run !== undefined)
            hits.push(...runnersIn({ text: step.run, baseDirs, reader, credential, followNested }));
        if (step.uses !== undefined) {
            for (const [key, value] of Object.entries(step.with))
                hits.push(...runnersIn({
                    text: value,
                    baseDirs,
                    reader,
                    credential,
                    followNested,
                    prose: PROSE_KEY.test(key),
                    claudeArgs: key === 'claude_args' && isPinnedClaudeAction(step.uses)
                }));
            if (installsThroughAction({ uses: step.uses?.raw, with: step.with }))
                hits.push(...runnersIn({ text: 'pnpm install', baseDirs, reader, credential, followNested }));
        }
        return hits;
    };
    /** Action directories a workflow step uses, and whether the job holds a credential. */
    const workflowUses = [];
    /** Local `uses:` paths with a `..` segment: never read, so a credential job using one fails closed. */
    const climbs = [];
    for (const file of scan.files) {
        if (file.class === 'unparseable')
            continue;
        const { model } = file;
        const lines = model.text.split('\n');
        for (const job of model.jobs) {
            const info = file.jobs.find((candidate) => candidate.jobId === job.id);
            const inheritsIdToken = job.defaultTokenPermissions && callerGrants(model.file, new Set());
            const credential = holdsCredential({ job, info, inheritsIdToken });
            const followNested = grantsIdToken(job) || inheritsIdToken;
            const jobDirs = job.workingDirectory === undefined ? [] : [job.workingDirectory];
            for (const [key, value] of Object.entries(job.withValues))
                emit({
                    file: model.file,
                    lines,
                    from: job.line,
                    hits: runnersIn({
                        text: value,
                        baseDirs: jobDirs,
                        reader,
                        credential,
                        followNested,
                        prose: PROSE_KEY.test(key)
                    }),
                    credential
                });
            for (const step of job.steps) {
                const dir = step.workingDirectory ?? job.workingDirectory;
                const baseDirs = dir === undefined ? [] : [dir];
                emit({
                    file: model.file,
                    lines,
                    from: step.line,
                    hits: readStep({ step, baseDirs, credential, followNested }),
                    credential
                });
                if (step.uses === undefined)
                    continue;
                const site = {
                    file: model.file,
                    line: step.line,
                    covered: info?.holdsPublishCredential === true
                };
                for (const directory of actionDirectories({ uses: step.uses, repository, root: scan.root }))
                    workflowUses.push({ directory, credential, site });
                if (climbsOut({ uses: step.uses, repository }))
                    climbs.push({ from: undefined, credential, site, path: step.uses.path });
            }
        }
    }
    // Every action a workflow reaches, and every action it reaches in turn, is read once; the walk is
    // bounded by the visited set, so a cycle ends it.
    const reads = new Map();
    const readAction = (directory) => {
        let read = reads.get(directory);
        if (read === undefined) {
            read = readComposite({ root: scan.root, directory });
            reads.set(directory, read);
        }
        return read;
    };
    const edges = new Map();
    const all = new Set(listActionDirectories(scan.root));
    for (const use of workflowUses)
        all.add(use.directory);
    const queue = [...all];
    for (let at = 0; at < queue.length && at < MAX_ACTION_DIRECTORIES * 4; at += 1) {
        const directory = queue[at] ?? '';
        const read = readAction(directory);
        if (read.kind !== 'composite')
            continue;
        for (const step of read.steps) {
            if (step.uses === undefined)
                continue;
            const nested = parseUses(step.uses);
            if (climbsOut({ uses: nested, repository }))
                climbs.push({
                    from: directory,
                    credential: false,
                    site: { file: read.file, line: step.line, covered: false },
                    path: nested.path
                });
            for (const to of actionDirectories({ uses: nested, repository, root: scan.root })) {
                edges.set(directory, [
                    ...(edges.get(directory) ?? []),
                    { to, file: read.file, line: step.line }
                ]);
                if (!all.has(to)) {
                    all.add(to);
                    queue.push(to);
                }
            }
        }
    }
    // Credential status passes from a credential job to every action it uses, and on through the
    // actions those use.
    const credentialed = new Map();
    const spread = [];
    for (const use of workflowUses)
        if (use.credential && !credentialed.has(use.directory)) {
            credentialed.set(use.directory, use.site);
            spread.push(use.directory);
        }
    for (let at = 0; at < spread.length; at += 1)
        for (const edge of edges.get(spread[at] ?? '') ?? [])
            if (!credentialed.has(edge.to)) {
                credentialed.set(edge.to, {
                    file: edge.file,
                    line: edge.line,
                    covered: credentialed.get(spread[at] ?? '')?.covered === true
                });
                spread.push(edge.to);
            }
    for (const climb of climbs) {
        const site = climb.from === undefined
            ? climb.credential
                ? climb.site
                : undefined
            : credentialed.has(climb.from)
                ? {
                    ...climb.site,
                    covered: credentialed.get(climb.from)?.covered === true
                }
                : undefined;
        if (site !== undefined && !site.covered)
            findings.push({
                ruleId: REGISTRY_RUNNER_CREDENTIAL_RULE,
                file: site.file,
                line: site.line,
                message: `The local action \`${climb.path}\` is used in a job that holds a credential and could not be read (its path climbs out of the directory with \`..\`), so the check cannot confirm that it fetches nothing from the registry.`,
                severity: 'error'
            });
    }
    const actionFiles = [];
    for (const directory of [...all].sort()) {
        const read = readAction(directory);
        const credential = credentialed.has(directory);
        if (read.kind === 'unreadable') {
            // Fail closed: a credential job runs an action whose code the check cannot see.
            const site = credentialed.get(directory);
            if (site !== undefined && !site.covered)
                findings.push({
                    ruleId: REGISTRY_RUNNER_CREDENTIAL_RULE,
                    file: site.file,
                    line: site.line,
                    message: `The local action \`${directory}\` is used in a job that holds a credential and could not be read (${read.reason}), so the check cannot confirm that it fetches nothing from the registry.`,
                    severity: 'error'
                });
            continue;
        }
        if (read.kind !== 'composite')
            continue;
        const lines = read.text.split('\n');
        actionFiles.push(actionAsFile({ file: read.file, text: read.text }));
        for (const step of read.steps)
            emit({
                file: read.file,
                lines,
                from: step.line,
                hits: readStep({
                    step: {
                        with: step.with,
                        ...(step.run === undefined ? {} : { run: step.run }),
                        ...(step.uses === undefined ? {} : { uses: parseUses(step.uses) })
                    },
                    baseDirs: [],
                    credential
                }),
                credential
            });
    }
    return { findings, actionFiles };
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/rules/shared-caller.ts


/**
 * Exactly one expression: no nested opener or closer, so `${{ a }} x ${{ b }}` and `${{ a }}}}` fail.
 * Not trimmed, so padding or a block scalar's trailing newline fails too.
 */
const SINGLE_EXPRESSION = /^\$\{\{(?:(?!\$\{\{|\}\})[\s\S])+\}\}$/;
/**
 * An opt-in input takes a YAML boolean scalar or one expression. Decided on the YAML type, not
 * the text: a quoted `'false'` is a string, which GitHub would not treat as the boolean `false`.
 */
const isOptInValue = ({ type, value }) => type === 'boolean' || (type === 'string' && SINGLE_EXPRESSION.test(value));
const levelOf = ({ permissions, scope }) => {
    if (permissions.all === 'write-all')
        return 'write';
    if (permissions.all === 'read-all')
        return 'read';
    return permissions.scopes[scope] ?? 'none';
};
const exceedsCeiling = ({ permissions, ceiling }) => {
    if (permissions.all !== undefined)
        return [permissions.all];
    return Object.entries(permissions.scopes)
        .filter(([scope, level]) => levelRank(level) > levelRank(ceiling[scope] ?? 'none'))
        .map(([scope, level]) => `${scope}: ${level}`);
};
const ACCEPTED = (profile) => `${profile.allowedRefs.map((ref) => `\`@${ref}\``).join(' or ')} or a full commit SHA from the shared workflow repository's ${profile.allowedRefs.join('/')} branch (the merge commit of a merged pull request) no older than \`${RELEASE_PIN_FLOOR_SHA.slice(0, 7)}\``;
/** The reason a ref is rejected, or undefined when it is accepted. */
const refProblem = ({ ref, profile, context }) => {
    if (profile.allowedRefs.includes(ref))
        return undefined;
    const accepted = ACCEPTED(profile);
    if (!FULL_SHA.test(ref)) {
        return `must call the release workflow at ${accepted}, not \`${ref}\`.`;
    }
    const verdict = context.pins?.get(ref);
    if (verdict === undefined) {
        return `pins \`${ref}\`, which could not be verified (no resolution was available), so it is rejected; \`@${profile.allowedRefs[0]}\` always passes.`;
    }
    switch (verdict.kind) {
        case 'verified':
            return undefined;
        case 'not-on-main':
            return `pins \`${ref}\`, which is not on the shared workflow repository's ${profile.allowedRefs.join('/')} branch; use ${accepted}.`;
        case 'older-than-floor':
            return `pins \`${ref}\`, which is older than the required floor \`${RELEASE_PIN_FLOOR_SHA.slice(0, 7)}\`; use ${accepted}.`;
        case 'not-merge-commit':
            return `pins \`${ref}\`, which is not the merge commit of a pull request merged into ${profile.allowedRefs.join('/')}; use ${accepted}.`;
        case 'unverifiable':
            return `pins \`${ref}\`, which could not be verified (${verdict.reason}), so it is rejected; \`@${profile.allowedRefs[0]}\` always passes.`;
    }
};
/**
 * Rules for workflow files that call the shared npm release workflow. The
 * profile (events, inputs, secrets, floor) comes from the canonical trigger and
 * release files, so a canonical change moves these rules without a code edit.
 */
const checkSharedCaller = ({ model, scan, profile, context }) => {
    const findings = [];
    const add = ({ ruleId, line, message }) => {
        findings.push({ ruleId, file: model.file, line, message, severity: 'error' });
    };
    const callingJobs = model.jobs.filter((job) => job.uses !== undefined && isSharedCallee(job.uses));
    const callingIds = new Set(callingJobs.map((job) => job.id));
    // caller/callee
    for (const job of callingJobs) {
        const uses = job.uses;
        if (uses === undefined)
            continue;
        if (uses.local) {
            if (!sameRepository({ a: context.repository, b: CALLEE_REPOSITORY })) {
                add({
                    ruleId: 'caller/callee',
                    line: job.line,
                    message: `Job \`${job.id}\` must call \`${profile.callee}\` at ${ACCEPTED(profile)}; a local path is accepted only in ${CALLEE_REPOSITORY}.`
                });
            }
            continue;
        }
        const target = uses.raw.slice(0, uses.raw.lastIndexOf('@'));
        if (normalizeWorkflowTarget(target) !== normalizeWorkflowTarget(profile.callee)) {
            add({
                ruleId: 'caller/callee',
                line: job.line,
                message: `Job \`${job.id}\` must call \`${profile.callee}\`, not \`${target}\`.`
            });
        }
        else {
            const problem = refProblem({ ref: uses.ref, profile, context });
            if (problem !== undefined) {
                add({
                    ruleId: 'caller/callee',
                    line: job.line,
                    message: `Job \`${job.id}\` ${problem}`
                });
            }
        }
    }
    // caller/events
    const checkPush = (event) => {
        const branches = event.branches ?? [];
        const onlyDefault = branches.length === 1 && branches[0] === context.defaultBranch;
        if (!onlyDefault || event.branchesIgnore !== undefined) {
            add({
                ruleId: 'caller/events',
                line: event.line,
                message: `\`push\` must be limited to the default branch \`${context.defaultBranch}\` with \`branches: [${context.defaultBranch}]\`.`
            });
        }
        if (event.tags !== undefined || event.tagsIgnore !== undefined) {
            add({
                ruleId: 'caller/events',
                line: event.line,
                message: '`push` must not declare `tags` or `tags-ignore`.'
            });
        }
    };
    for (const event of model.events) {
        if (event.name === 'pull_request_target') {
            add({
                ruleId: 'caller/pull-request-target',
                line: event.line,
                message: 'A release caller must not use the `pull_request_target` event.'
            });
            continue;
        }
        const allowed = profile.allowedEvents[event.name];
        if (allowed === undefined) {
            add({
                ruleId: 'caller/events',
                line: event.line,
                message: `Event \`${event.name}\` is not one of the events the canonical trigger uses: ${Object.keys(profile.allowedEvents).join(', ')}.`
            });
            continue;
        }
        if (event.name === 'push')
            checkPush(event);
        for (const input of event.inputs) {
            if (!allowed.inputs.includes(input)) {
                add({
                    ruleId: 'caller/events',
                    line: event.line,
                    message: `\`${event.name}\` input \`${input}\` is not declared by the canonical trigger.`
                });
            }
        }
    }
    // caller/permissions-ceiling
    if (!model.permissions.present) {
        add({
            ruleId: 'caller/permissions-ceiling',
            line: 1,
            message: 'A top-level `permissions` block is required.'
        });
    }
    const ceilingList = Object.entries(profile.ceiling)
        .map(([scope, level]) => `${scope}: ${level}`)
        .join(', ');
    for (const exceeded of exceedsCeiling({
        permissions: model.permissions,
        ceiling: profile.ceiling
    })) {
        add({
            ruleId: 'caller/permissions-ceiling',
            line: model.permissions.line,
            message: `Top-level permission \`${exceeded}\` exceeds the allowed ceiling (${ceilingList}).`
        });
    }
    for (const job of model.jobs) {
        for (const exceeded of exceedsCeiling({
            permissions: job.permissions,
            ceiling: profile.ceiling
        })) {
            add({
                ruleId: 'caller/permissions-ceiling',
                line: job.permissions.line,
                message: `Job \`${job.id}\` permission \`${exceeded}\` exceeds the allowed ceiling (${ceilingList}).`
            });
        }
    }
    // caller/permissions-floor
    for (const job of callingJobs) {
        // With no block at either level the token default applies; the ceiling rule reports that.
        if (job.defaultTokenPermissions)
            continue;
        for (const [scope, required] of Object.entries(profile.floor)) {
            const held = levelOf({ permissions: job.effectivePermissions, scope });
            if (levelRank(held) < levelRank(required)) {
                add({
                    ruleId: 'caller/permissions-floor',
                    line: job.line,
                    message: `Job \`${job.id}\` must grant \`${scope}: ${required}\` to the release workflow.`
                });
            }
        }
    }
    // caller/publish-permission-scope
    for (const jobScan of scan.jobs) {
        if (callingIds.has(jobScan.jobId) || !jobScan.holdsPublishCredential)
            continue;
        const job = model.jobs.find((candidate) => candidate.id === jobScan.jobId);
        add({
            ruleId: 'caller/publish-permission-scope',
            line: job?.line ?? 1,
            message: `Only the job that calls the release workflow may hold \`id-token: write\` or an npm token; job \`${jobScan.jobId}\` must not.`
        });
    }
    // caller/secrets and caller/inputs
    for (const job of callingJobs) {
        if (job.secrets.inherit) {
            add({
                ruleId: 'caller/secrets-inherit',
                line: job.line,
                message: `Job \`${job.id}\` must pass secrets by name; \`secrets: inherit\` is not allowed.`
            });
        }
        for (const name of job.secrets.names) {
            if (!profile.secretNames.includes(name)) {
                add({
                    ruleId: 'caller/secrets',
                    line: job.line,
                    message: `Secret \`${name}\` is not one the canonical trigger passes (${profile.secretNames.join(', ')}).`
                });
            }
        }
        for (const key of job.withKeys) {
            if (profile.withKeys.includes(key))
                continue;
            if (profile.optInWithKeys.includes(key)) {
                const value = job.withValues[key] ?? '';
                if (!isOptInValue({ type: job.withTypes[key], value })) {
                    add({
                        ruleId: 'caller/inputs',
                        line: job.line,
                        message: `\`with\` key \`${key}\` must be an unquoted \`true\` or \`false\`, or one \`\${{ ... }}\` expression, not \`${value}\`.`
                    });
                }
                continue;
            }
            add({
                ruleId: 'caller/inputs',
                line: job.line,
                message: `\`with\` key \`${key}\` is not allowed. The canonical trigger passes: ${profile.withKeys.join(', ') || '(none)'}. Allowed opt-ins: ${profile.optInWithKeys.join(', ') || '(none)'}.`
            });
        }
    }
    return findings;
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/engine.ts






/** An unreadable file is only a failure when it could be a release workflow; otherwise it is a notice. */
const unparseableFinding = (file) => {
    const { model } = file;
    // A file that was never read (too large, not a regular file) could hold anything, so it always fails.
    const mentionsRelease = model.unreadable === true || model.text.includes(CALLEE_PATH) || runsPublishText(model.text);
    return {
        ruleId: 'workflow/unparseable',
        file: model.file,
        line: 1,
        message: `The workflow file could not be read (${model.parseError ?? 'unknown error'}), so it cannot be checked.`,
        severity: mentionsRelease ? 'error' : 'notice'
    };
};
/**
 * The only publisher findings the reference workflow may carry as notices. The
 * set is closed on purpose: a new rule, or any other condition on that file,
 * stays an error so a change to the reference cannot add a defect unseen.
 */
const REFERENCE_DOWNGRADE_RULES = new Set([
    'publisher/publishing-dispatch',
    'publisher/id-token-with-code',
    'publisher/environment'
]);
/**
 * The shared release workflow is the reference this checker derives its
 * profile from, so it is allowed to differ from the rules derived from it in
 * the three ways named above. It applies only when the run's own repository
 * identity (never a value read from the scanned tree) is the canonical
 * repository and the file is exactly the canonical path; every other rule and
 * every other file is checked normally, and a fork or copy gets no exclusion.
 */
const downgradeCanonicalCalleeFindings = ({ findings, repository }) => !sameRepository({ a: repository, b: CALLEE_REPOSITORY })
    ? findings
    : findings.map((finding) => finding.file === CALLEE_PATH &&
        REFERENCE_DOWNGRADE_RULES.has(finding.ruleId) &&
        finding.severity === 'error'
        ? { ...finding, severity: 'notice' }
        : finding);
/** The same rule reporting the same message at the same place is one finding, however many steps led to it. */
const unique = (findings) => {
    const seen = new Set();
    return findings.filter((f) => {
        const key = JSON.stringify([f.ruleId, f.file, f.line, f.message, f.severity]);
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
};
const byLocation = (a, b) => a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1;
const runChecks = ({ root, profile, context }) => {
    const scan = scanRepo({ root, repository: context.repository });
    const findings = [];
    const notInScope = [];
    for (const file of scan.files) {
        const params = { model: file.model, scan: file, profile, context };
        if (file.class === 'unparseable')
            findings.push(unparseableFinding(file));
        else if (file.class === 'shared-caller')
            findings.push(...checkSharedCaller(params));
        else if (file.class === 'bespoke-publisher')
            findings.push(...checkBespokePublisher(params));
        else {
            notInScope.push(file.model.file);
            findings.push(...checkUnclassifiedJobs(params));
        }
    }
    // Every workflow and composite action is read, not only the release files: a run-time registry fetch
    // bypasses the lockfile wherever it runs.
    const runners = checkRegistryRunners({ scan, repository: context.repository });
    findings.push(...runners.findings);
    const applied = applyExceptions({
        findings,
        files: [...scan.files, ...runners.actionFiles],
        today: context.today
    });
    return {
        findings: unique(downgradeCanonicalCalleeFindings({
            findings: applied.findings,
            repository: context.repository
        })).sort(byLocation),
        exceptions: applied.exceptions,
        notInScope
    };
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/pin-resolver.ts

const REQUEST_TIMEOUT_MS = 10_000;
const BRANCH = 'main';
/** Distinct SHAs resolved per run; above it every pin is rejected so a pull request cannot spend the job token's rate limit. */
const MAX_DISTINCT_SHAS = 20;
/**
 * One GET of a fixed api.github.com path under the shared repository. Anything
 * other than a 200 JSON body is an error, never a pass: callers turn it into an
 * unverifiable pin.
 */
const getJson = async ({ path, fetchFn, token, timeoutMs }) => {
    const url = `https://api.github.com/repos/${CALLEE_REPOSITORY}/${path}`;
    const headers = {
        accept: 'application/vnd.github+json',
        'user-agent': 'release-conformance'
    };
    if (token !== undefined)
        headers['authorization'] = `Bearer ${token}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        // A redirect could carry the Authorization header to another origin, so any redirect is an error.
        const response = await fetchFn(url, {
            headers,
            signal: controller.signal,
            redirect: 'error'
        });
        if (response.status >= 300 && response.status < 400) {
            return { ok: false, reason: `unexpected redirect (HTTP ${response.status})` };
        }
        if (response.status !== 200) {
            if (response.status === 403 || response.status === 429) {
                const limited = response.headers?.get('x-ratelimit-remaining') === '0' ||
                    response.headers?.get('retry-after') != null ||
                    /rate limit/i.test(await response.json().then(JSON.stringify, () => ''));
                if (limited) {
                    return {
                        ok: false,
                        reason: `HTTP ${response.status}, GitHub API rate limit reached; a re-run clears it`
                    };
                }
            }
            return { ok: false, reason: `HTTP ${response.status}` };
        }
        return { ok: true, body: await response.json() };
    }
    catch (err) {
        if (controller.signal.aborted)
            return { ok: false, reason: `timed out after ${timeoutMs} ms` };
        // fetch reports a refused redirect and a network failure alike (a TypeError), so say both.
        if (err instanceof TypeError) {
            const cause = err.cause instanceof Error ? err.cause.message : '';
            return {
                ok: false,
                reason: /redirect/i.test(`${err.message} ${cause}`)
                    ? 'redirect refused'
                    : 'redirect refused or network error'
            };
        }
        return { ok: false, reason: err instanceof Error ? err.name : 'request failed' };
    }
    finally {
        clearTimeout(timer);
    }
};
const compare = async ({ base, head, ...rest }) => {
    const fetched = await getJson({ path: `compare/${base}...${head}?per_page=1`, ...rest });
    if (!fetched.ok)
        return fetched;
    const body = fetched.body;
    const status = typeof body === 'object' && body !== null && 'status' in body ? body.status : undefined;
    if (status === 'ahead' ||
        status === 'identical' ||
        status === 'behind' ||
        status === 'diverged') {
        return { ok: true, status };
    }
    return { ok: false, reason: 'unexpected response body' };
};
const PULLS_PAGE = 100;
const pin_resolver_isRecord = (value) => typeof value === 'object' && value !== null;
/**
 * The pull requests that contain a commit. A pin must be the merge commit of
 * one merged into main: a commit inside a merged branch was never the tip of
 * main and may hold a state nobody reviewed on its own.
 */
const mergeCommitCheck = async ({ sha, ...rest }) => {
    const fetched = await getJson({ path: `commits/${sha}/pulls?per_page=${PULLS_PAGE}`, ...rest });
    if (!fetched.ok)
        return fetched;
    if (!Array.isArray(fetched.body))
        return { ok: false, reason: 'unexpected response body' };
    const items = fetched.body;
    const matches = items.some((item) => {
        if (!pin_resolver_isRecord(item))
            return false;
        const { base, merge_commit_sha: mergeSha, merged_at: mergedAt } = item;
        // The lookup can list pull requests of forks; only one into the shared repository's own main counts.
        const baseRepo = pin_resolver_isRecord(base) ? base['repo'] : undefined;
        const baseRepoName = pin_resolver_isRecord(baseRepo) ? baseRepo['full_name'] : undefined;
        return (typeof mergedAt === 'string' &&
            mergedAt !== '' &&
            pin_resolver_isRecord(base) &&
            base['ref'] === BRANCH &&
            typeof baseRepoName === 'string' &&
            baseRepoName.toLowerCase() === CALLEE_REPOSITORY.toLowerCase() &&
            typeof mergeSha === 'string' &&
            mergeSha.toLowerCase() === sha);
    });
    if (matches)
        return { ok: true, merge: true };
    // A full page with no match may hide the match on the next page; that is unknown, not a rejection.
    if (items.length >= PULLS_PAGE) {
        return { ok: false, reason: `more than ${PULLS_PAGE - 1} pull requests list this commit` };
    }
    return { ok: true, merge: false };
};
const reaches = (result) => result.ok ? result.status === 'ahead' || result.status === 'identical' : undefined;
/**
 * Resolves each distinct SHA once, with two compares and one pull-request lookup: is it reachable from
 * the shared repository's main, does it descend from the required floor, and is it the merge commit of a merged pull request.
 * SHAs are resolved one after another (each SHA's three calls run together) so a run never opens dozens of requests at once.
 * The optional `token` is sent only to the compare and commit-pulls endpoints
 * of 0xPolygon/pipelines on api.github.com, and only when given; the entry point passes the calling job's own token.
 */
const resolvePins = async ({ shas, fetchFn = fetch, token, timeoutMs = REQUEST_TIMEOUT_MS, floor = RELEASE_PIN_FLOOR_SHA, maxShas = MAX_DISTINCT_SHAS }) => {
    const distinct = [...new Set(shas)];
    if (distinct.length > maxShas) {
        const reason = `more than ${maxShas} distinct commit SHAs are pinned, so none were checked; pin fewer or use \`@main\``;
        return new Map(distinct.map((sha) => [sha, { kind: 'unverifiable', reason }]));
    }
    const entries = [];
    for (const sha of distinct) {
        entries.push(await (async () => {
            // Checked here, before any URL is built, so no caller can steer the token to another path.
            if (!FULL_SHA.test(sha) || !FULL_SHA.test(floor)) {
                return [
                    sha,
                    { kind: 'unverifiable', reason: 'not a full 40-character lowercase commit SHA' }
                ];
            }
            const [onMain, aboveFloor, merged] = await Promise.all([
                compare({ base: sha, head: BRANCH, fetchFn, token, timeoutMs }),
                compare({ base: floor, head: sha, fetchFn, token, timeoutMs }),
                mergeCommitCheck({ sha, fetchFn, token, timeoutMs })
            ]);
            if (reaches(onMain) === false)
                return [sha, { kind: 'not-on-main' }];
            // An unverifiable main compare must not read as a definite floor verdict.
            if (onMain.ok && reaches(aboveFloor) === false)
                return [sha, { kind: 'older-than-floor' }];
            if (merged.ok && !merged.merge)
                return [sha, { kind: 'not-merge-commit' }];
            for (const result of [onMain, aboveFloor, merged]) {
                if (!result.ok)
                    return [sha, { kind: 'unverifiable', reason: result.reason }];
            }
            return [sha, { kind: 'verified' }];
        })());
    }
    return new Map(entries);
};

;// CONCATENATED MODULE: ./packages/release-conformance/src/pin-collection.ts



/**
 * The full SHAs that shared callers pin the release workflow to. Only refs whose
 * target is the shared workflow itself are collected, matched case-insensitively
 * as the rule matches it; the rule rejects any other target without a lookup.
 */
const collectPinnedShas = ({ scanned, profile }) => {
    const pinned = new Set();
    const callee = normalizeWorkflowTarget(profile.callee);
    for (const file of scanned.files) {
        if (file.class !== 'shared-caller')
            continue;
        for (const job of file.model.jobs) {
            const uses = job.uses;
            if (uses === undefined || uses.local || !isSharedCallee(uses) || !FULL_SHA.test(uses.ref)) {
                continue;
            }
            if (normalizeWorkflowTarget(`${uses.owner}/${uses.repo}/${uses.path}`) !== callee)
                continue;
            pinned.add(uses.ref);
        }
    }
    return pinned;
};
/** Verdicts for every SHA the scanned callers pin; the token goes only to the resolver. */
const resolveScannedPins = ({ scanned, profile, token, fetchFn }) => resolvePins({
    shas: collectPinnedShas({ scanned, profile }),
    ...(token === undefined || token === '' ? {} : { token }),
    ...(fetchFn === undefined ? {} : { fetchFn })
});

;// CONCATENATED MODULE: ./packages/release-conformance/src/report.ts
/**
 * Every value that comes from the repository under review (file names, keys,
 * reasons) reaches the runner as text that the runner parses: workflow commands
 * on the log, Markdown in the job summary. Escaping here is what keeps a crafted
 * value from becoming a second command or a second table row.
 */
/** Workflow-command message text: `%`, CR and LF are the only characters the runner decodes. */
const escapeCommandData = (value) => value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
/** Workflow-command property text: the data escapes plus the two property delimiters. */
const escapeCommandProperty = (value) => escapeCommandData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
/** Markdown table cell text: one line, no HTML, no link, emphasis, code or table syntax. */
const escapeMarkdown = (value) => value
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()|~]/g, (char) => `\\${char}`)
    // Break what the Markdown renderer would turn into a link or a mention.
    .replace(/:\/\//g, ':\u200b//')
    .replace(/www\./gi, (match) => `${match.slice(0, 3)}\u200b.`)
    .replace(/@/g, '@\u200b');
const CLASS_LABEL = {
    'shared-caller': 'shared caller',
    'bespoke-publisher': 'bespoke publisher',
    unparseable: 'unreadable'
};
const annotation = ({ finding }) => {
    const command = finding.severity === 'error' ? 'error' : 'notice';
    const file = escapeCommandProperty(finding.file);
    const title = escapeCommandProperty(finding.ruleId);
    return `::${command} file=${file},line=${Math.max(1, Math.trunc(finding.line))},title=${title}::${escapeCommandData(finding.message)}`;
};
const exceptionAnnotation = ({ exception }) => {
    const file = escapeCommandProperty(exception.file);
    const title = escapeCommandProperty(`${exception.ruleId} (exception)`);
    const message = `Exception active until ${exception.until}: ${exception.reason}`;
    return `::notice file=${file},line=${Math.max(1, Math.trunc(exception.line))},title=${title}::${escapeCommandData(message)}`;
};
/** Exactly one workflow command per finding and per active exception. */
const formatAnnotations = ({ result }) => [
    ...result.findings.map((finding) => annotation({ finding })),
    ...result.exceptions.map((exception) => exceptionAnnotation({ exception }))
];
const table = ({ header, rows }) => [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`)
];
const formatSummary = ({ result, inScope }) => {
    const errors = result.findings.filter((f) => f.severity === 'error').length;
    const lines = ['## Release workflow conformance', ''];
    lines.push(errors === 0 ? 'No errors.' : `${errors} ${errors === 1 ? 'error' : 'errors'} must be fixed.`, '');
    if (inScope.length === 0) {
        lines.push('Nothing in scope: no workflow here calls or runs an npm publish.', '');
    }
    else {
        lines.push('### Files in scope', '');
        lines.push(...table({
            header: ['File', 'Class'],
            rows: inScope.map((f) => [escapeMarkdown(f.file), CLASS_LABEL[f.class]])
        }), '');
    }
    if (result.findings.length > 0) {
        lines.push('### Findings', '');
        lines.push(...table({
            header: ['Rule', 'Severity', 'File', 'Line', 'Message'],
            rows: result.findings.map((f) => [
                escapeMarkdown(f.ruleId),
                f.severity,
                escapeMarkdown(f.file),
                String(Math.trunc(f.line)),
                escapeMarkdown(f.message)
            ])
        }), '');
    }
    if (result.exceptions.length > 0) {
        lines.push('### Active exceptions', '');
        lines.push(...table({
            header: ['Rule', 'File', 'Until', 'Reason'],
            rows: result.exceptions.map((e) => [
                escapeMarkdown(e.ruleId),
                escapeMarkdown(e.file),
                escapeMarkdown(e.until),
                escapeMarkdown(e.reason)
            ])
        }), '');
    }
    if (result.notInScope.length > 0) {
        lines.push('### Files not in scope', '');
        lines.push(...result.notInScope.map((file) => `- ${escapeMarkdown(file)}`), '');
    }
    return `${lines.join('\n')}\n`;
};
const formatJson = ({ result, inScope, context }) => `${JSON.stringify({
    repository: context.repository,
    defaultBranch: context.defaultBranch,
    date: context.today,
    errorCount: result.findings.filter((f) => f.severity === 'error').length,
    findings: result.findings,
    exceptions: result.exceptions,
    inScope,
    notInScope: result.notInScope
}, null, 2)}\n`;

;// CONCATENATED MODULE: ./packages/release-conformance/src/index.ts









const VERSION = '1.0.0';
const MIN_NODE_MAJOR = 20;
const TRIGGER_FILE = '.github/workflows/apps-npm-release-trigger.yml';
const RELEASE_FILE = '.github/workflows/apps-npm-release.yml';
/** Raised for a usage or environment problem; the process exits 2, never 0 or 1. */
class UsageError extends Error {
}
const USAGE = `Usage: release-conformance [options]

Options (each also reads the environment variable shown):
  --root <dir>             repository under review (RC_ROOT, default ".")
  --canonical-dir <dir>    checkout holding the shared release workflow and its trigger (RC_CANONICAL_DIR)
  --default-branch <name>  the repository's default branch (RC_DEFAULT_BRANCH)
  --repository <owner/name>  repository name for the report (RC_REPOSITORY, GITHUB_REPOSITORY)
  --json <file>            also write the findings as JSON to this file
  --today <YYYY-MM-DD>     override the UTC date used for exception expiry (tests)
  --version                print the version and exit

Exit status: 0 no errors, 1 at least one error, 2 usage or internal error.
`;
const loadProfile = (canonicalDir) => {
    const read = (relative) => {
        const path = (0,external_node_path_namespaceObject.join)(canonicalDir, relative);
        if (!(0,external_node_fs_namespaceObject.existsSync)(path))
            throw new UsageError(`Canonical file not found: ${path}`);
        const model = parseWorkflow({ file: relative, text: (0,external_node_fs_namespaceObject.readFileSync)(path, 'utf8') });
        if (model.parseError !== undefined) {
            throw new UsageError(`Canonical file ${path} could not be read: ${model.parseError}`);
        }
        return model;
    };
    return deriveProfile({ trigger: read(TRIGGER_FILE), release: read(RELEASE_FILE) });
};
const requireDirectory = ({ path, what }) => {
    if (!(0,external_node_fs_namespaceObject.existsSync)(path) || !(0,external_node_fs_namespaceObject.statSync)(path).isDirectory()) {
        throw new UsageError(`${what} is not a directory: ${path}`);
    }
};
const main = async () => {
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    if (nodeMajor < MIN_NODE_MAJOR) {
        throw new UsageError(`Node ${MIN_NODE_MAJOR} or newer is required; this is Node ${process.versions.node}.`);
    }
    let values;
    try {
        ({ values } = (0,external_node_util_namespaceObject.parseArgs)({
            args: process.argv.slice(2),
            options: {
                root: { type: 'string' },
                'canonical-dir': { type: 'string' },
                'default-branch': { type: 'string' },
                repository: { type: 'string' },
                json: { type: 'string' },
                today: { type: 'string' },
                version: { type: 'boolean' },
                help: { type: 'boolean' }
            },
            strict: true,
            allowPositionals: false
        }));
    }
    catch (err) {
        throw new UsageError(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    }
    if (values.version === true) {
        process.stdout.write(`release-conformance ${VERSION}\n`);
        return 0;
    }
    if (values.help === true) {
        process.stdout.write(USAGE);
        return 0;
    }
    const env = process.env;
    const pick = (flag, name) => {
        if (flag !== undefined)
            return flag;
        const fromEnv = env[name];
        return fromEnv === undefined || fromEnv.trim() === '' ? undefined : fromEnv;
    };
    const root = (0,external_node_path_namespaceObject.resolve)(pick(values.root, 'RC_ROOT') ?? '.');
    const canonicalDirInput = pick(values['canonical-dir'], 'RC_CANONICAL_DIR');
    const defaultBranch = pick(values['default-branch'], 'RC_DEFAULT_BRANCH')?.trim();
    const repository = pick(values.repository, 'RC_REPOSITORY') ?? pick(undefined, 'GITHUB_REPOSITORY') ?? 'unknown';
    const today = values.today ?? new Date().toISOString().slice(0, 10);
    if (defaultBranch === undefined || defaultBranch === '') {
        throw new UsageError('The default branch is required (--default-branch or RC_DEFAULT_BRANCH).');
    }
    if (canonicalDirInput === undefined) {
        throw new UsageError('The canonical directory is required (--canonical-dir or RC_CANONICAL_DIR).');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
        throw new UsageError(`--today must be YYYY-MM-DD, got: ${today}`);
    }
    const canonicalDir = (0,external_node_path_namespaceObject.resolve)(canonicalDirInput);
    requireDirectory({ path: root, what: 'The root' });
    requireDirectory({ path: canonicalDir, what: 'The canonical directory' });
    const profile = loadProfile(canonicalDir);
    const scanned = scanRepo({ root, repository });
    // Rules stay synchronous and offline: the only network use is resolving pinned SHAs here, once each.
    const pins = await resolveScannedPins({ scanned, profile, token: env['RC_GITHUB_TOKEN'] });
    const context = { defaultBranch, repository, today, pins };
    const result = runChecks({ root, profile, context });
    const inScope = scanned.files.flatMap((file) => file.class === 'not-in-scope' ? [] : [{ file: file.model.file, class: file.class }]);
    for (const line of formatAnnotations({ result }))
        process.stdout.write(`${line}\n`);
    const errors = result.findings.filter((f) => f.severity === 'error').length;
    process.stdout.write(inScope.length === 0 && errors === 0
        ? 'release-conformance: nothing in scope.\n'
        : `release-conformance: ${inScope.length} file(s) in scope, ${errors} error(s).\n`);
    const summaryPath = env['GITHUB_STEP_SUMMARY'];
    if (summaryPath !== undefined && summaryPath !== '') {
        (0,external_node_fs_namespaceObject.appendFileSync)(summaryPath, formatSummary({ result, inScope }));
    }
    if (values.json !== undefined) {
        (0,external_node_fs_namespaceObject.writeFileSync)(values.json, formatJson({ result, inScope, context }));
    }
    return errors > 0 ? 1 : 0;
};
// A main() that never settles or crashes must not exit 0; only a settled run overwrites this.
process.exitCode = 2;
main().then((code) => {
    process.exitCode = code;
}, (err) => {
    const message = err instanceof Error ? err.message : String(err);
    // A crash must never read as a pass: any failure here is exit 2.
    process.stderr.write(`release-conformance: ${escapeCommandData(message)}\n`);
    process.exitCode = 2;
});

