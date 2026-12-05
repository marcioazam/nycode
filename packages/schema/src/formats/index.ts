// The format checks of JSON Schema 2020-12, for compile()'s `formats` option. An optional entry point: schemas
// compiled without it treat `format` as an annotation and do not bundle these checks.

import type { FormatCheck } from "../types.ts";
import { IsDate } from "./date-time/date.ts";
import { IsDateTime } from "./date-time/date-time.ts";
import { IsDuration } from "./date-time/duration.ts";
import { IsTime } from "./date-time/time.ts";
import { IsEmail } from "./email.ts";
import { IsHostname } from "./hostname/hostname.ts";
import { IsIdnHostname } from "./hostname/idn-hostname.ts";
import { IsIdnEmail } from "./idn-email.ts";
import { IsIPv4 } from "./ipv4.ts";
import { IsIPv6 } from "./ipv6.ts";
import { IsJsonPointer } from "./json-pointer/json-pointer.ts";
import { IsJsonPointerUriFragment } from "./json-pointer/json-pointer-uri-fragment.ts";
import { IsRelativeJsonPointer } from "./json-pointer/relative-json-pointer.ts";
import { IsRegex } from "./regex.ts";
import { IsIri } from "./uri/iri.ts";
import { IsIriReference } from "./uri/iri-reference.ts";
import { IsUri } from "./uri/uri.ts";
import { IsUriReference } from "./uri/uri-reference.ts";
import { IsUriTemplate } from "./uri/uri-template.ts";
import { IsUrl } from "./uri/url.ts";
import { IsUuid } from "./uuid.ts";

/**
 * Every format JSON Schema 2020-12 defines, by name, plus `url` and `json-pointer-uri-fragment`, which TypeBox and
 * ajv-formats also check. The checks are adapted from TypeBox 1.3.27 (MIT).
 */
export const formats: Readonly<Record<string, FormatCheck>> = Object.freeze({
	date: IsDate,
	"date-time": IsDateTime,
	duration: IsDuration,
	email: IsEmail,
	hostname: IsHostname,
	"idn-email": IsIdnEmail,
	"idn-hostname": IsIdnHostname,
	ipv4: IsIPv4,
	ipv6: IsIPv6,
	iri: IsIri,
	"iri-reference": IsIriReference,
	"json-pointer": IsJsonPointer,
	"json-pointer-uri-fragment": IsJsonPointerUriFragment,
	regex: IsRegex,
	"relative-json-pointer": IsRelativeJsonPointer,
	time: IsTime,
	uri: IsUri,
	"uri-reference": IsUriReference,
	"uri-template": IsUriTemplate,
	url: IsUrl,
	uuid: IsUuid,
});
