# Third-party notices

## Unicode CLDR Windows time zone data

`internal/calendar/ics/windows_zones.go` is derived from the territory `001`
entries in Unicode CLDR 49's `common/supplemental/windowsZones.xml`, pinned at
revision `96e54b273d2da4ec6fbad350ba19ff23fa24a588`.

The source data file contains the following notice:

> Copyright © 1991-2013 Unicode, Inc.
>
> CLDR data files are interpreted according to the LDML specification
> (http://unicode.org/reports/tr35/)
>
> For terms of use, see http://www.unicode.org/copyright.html

The CLDR repository states:

> All other content in this repo is released under UNICODE LICENSE V3

It applies the following notice to its data and software:

> Copyright © 2001-2026 Unicode, Inc.
>
> NOTICE TO USER: Carefully read the following legal agreement. BY DOWNLOADING,
> INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR SOFTWARE, YOU
> UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE TERMS AND CONDITIONS
> OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT DOWNLOAD, INSTALL, COPY,
> DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of
> data files and any associated documentation (the "Data Files") or software and
> any associated documentation (the "Software") to deal in the Data Files or
> Software without restriction, including without limitation the rights to use,
> copy, modify, merge, publish, distribute, and/or sell copies of the Data Files
> or Software, and to permit persons to whom the Data Files or Software are
> furnished to do so, provided that either (a) this copyright and permission
> notice appear with all copies of the Data Files or Software, or (b) this
> copyright and permission notice appear in associated Documentation.
>
> THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
> EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
> MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF THIRD
> PARTY RIGHTS.
>
> IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE BE
> LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES, OR ANY
> DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
> ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
> CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA FILES OR SOFTWARE.
>
> Except as contained in this notice, the name of a copyright holder shall not be
> used in advertising or otherwise to promote the sale, use or other dealings in
> these Data Files or Software without prior written authorization of the
> copyright holder.
>
> SPDX-License-Identifier: Unicode-3.0

## Distribution

This notice is included at `/THIRD_PARTY_NOTICES.md` in the server container,
inside standalone macOS server archives, and as a version-matched companion
asset beside the standalone Windows server executable. Source distributions and
release documentation link to this file from the README. The server remains a
single executable; the companion notice is documentation and is not required at
runtime.
